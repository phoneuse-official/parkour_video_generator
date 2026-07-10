import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  evaluateVpsSchedulerGate,
  planVpsSchedulerStarts,
  type VpsScheduledTask,
  type VpsResourceSnapshot,
  type VpsSchedulerPolicy,
} from "@/lib/vpsRenderScheduler";

const policy: VpsSchedulerPolicy = {
  minAvailableMemGb: 12,
  minAvailableDiskGb: 30,
  maxDiskUsedPercent: 82,
  maxLoad1: 12,
  maxActiveRenderProcesses: 2,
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
    diskAvailableGb: 120,
    diskTotalGb: 225,
    diskUsedPercent: 47,
    activeRenderPids: [],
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

  it("blocks render-heavy tasks when render slots are full", () => {
    const decision = evaluateVpsSchedulerGate(
      snapshot({ activeRenderPids: [123, 456] }),
      policy,
      { kind: "generic", resourceClass: "render-heavy" },
      0,
    );

    assert.equal(decision.ok, false);
    assert.match(decision.reason, /render slots busy/);
  });

  it("blocks render-heavy tasks when disk is too full", () => {
    const decision = evaluateVpsSchedulerGate(
      snapshot({ diskAvailableGb: 12, diskUsedPercent: 94 }),
      policy,
      { kind: "generic", resourceClass: "render-heavy" },
      0,
    );

    assert.equal(decision.ok, false);
    assert.match(decision.reason, /available disk|disk used/);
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
        snapshot({ memAvailableGb: 4, load1: 20, diskAvailableGb: 1, activeRenderPids: [123, 456] }),
        policy,
        { kind: "generic", resourceClass: "light" },
        1,
      ),
      { ok: true },
    );
  });

  it("does not let a held high-priority task block a runnable lower-priority task", () => {
    const timestamp = "2026-07-08T00:00:00.000Z";
    const task = (overrides: Partial<VpsScheduledTask>): VpsScheduledTask => ({
      id: "task", label: "Task", kind: "generic", resourceClass: "render-heavy",
      resourceUnits: 4, priority: 10, command: "true", cwd: "/tmp", status: "queued",
      attempts: 0, maxAttempts: 1, createdAt: timestamp, updatedAt: timestamp, ...overrides,
    });
    const plan = planVpsSchedulerStarts({
      tasks: [
        task({ id: "exclusive", kind: "exclusive-batch", priority: 100 }),
        task({ id: "light", resourceClass: "light", resourceUnits: 0, priority: 5 }),
      ],
      snapshot: snapshot({ activeExclusiveBatchPids: [999] }),
      policy: { ...policy, maxStartsPerTick: 2 },
    });
    assert.deepEqual(plan.startTaskIds, ["light"]);
    assert.equal(plan.holds[0]?.taskId, "exclusive");
  });

  it("fills two managed heavy slots when their resource units fit", () => {
    const timestamp = "2026-07-08T00:00:00.000Z";
    const base: VpsScheduledTask = {
      id: "one", label: "One", kind: "growth", resourceClass: "render-heavy",
      resourceUnits: 3, priority: 50, command: "true", cwd: "/tmp", status: "queued",
      attempts: 0, maxAttempts: 1, createdAt: timestamp, updatedAt: timestamp,
    };
    const plan = planVpsSchedulerStarts({
      tasks: [base, { ...base, id: "two", kind: "exclusive-batch", resourceUnits: 4, priority: 40 }],
      snapshot: snapshot(),
      policy: {
        ...policy,
        maxRunningHeavyTasks: 2,
        maxRunningResourceUnits: 8,
        maxStartsPerTick: 2,
      },
    });
    assert.deepEqual(plan.startTaskIds, ["one", "two"]);
  });
});
