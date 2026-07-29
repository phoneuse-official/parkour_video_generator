import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import {
  classifyVpsSchedulerAttempt,
  classifyVpsSystemdUnit,
  collectVpsResourceSnapshot,
  evaluateVpsSchedulerGate,
  normalizeVpsSchedulerTaskEnvelope,
  parseVpsSchedulerCompletionReceipt,
  planVpsSchedulerStarts,
  readVpsSchedulerCompletionReceipt,
  readVpsSchedulerState,
  tickVpsRenderScheduler,
  updateVpsSchedulerTask,
  vpsSchedulerCompletionReceiptPath,
  vpsSchedulerSystemdRunArgs,
  vpsSchedulerUnitNameForTask,
  withVpsSchedulerLock,
  writeVpsSchedulerState,
  type VpsScheduledTask,
  type VpsResourceSnapshot,
  type VpsSchedulerPolicy,
} from "@/lib/vpsRenderScheduler";

const execFileAsync = promisify(execFile);

function procStartTicks(raw: string): string {
  const suffix = raw.slice(raw.lastIndexOf(")") + 1).trim().split(/\s+/);
  const value = suffix[19];
  assert.match(value ?? "", /^\d+$/);
  return value!;
}

async function schedulerOwnerReceipt(token: string, pid: number, live: boolean): Promise<string> {
  const owner: Record<string, unknown> = {
    version: 1,
    token,
    pid,
    hostname: os.hostname(),
    createdAt: new Date().toISOString(),
  };
  if (process.platform === "linux") {
    owner.bootId = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
    owner.processStartTicks = live
      ? procStartTicks(await readFile(`/proc/${pid}/stat`, "utf8"))
      : "1";
  }
  return JSON.stringify(owner);
}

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

  it("normalizes every Exclusive task to the full render budget and brand priority", () => {
    const common = {
      kind: "exclusive-batch" as const,
      resourceClass: "light" as const,
      resourceUnits: 0,
      priority: 1,
      command: "true",
    };
    assert.deepEqual(
      normalizeVpsSchedulerTaskEnvelope({ ...common, label: "Dapital batch", uniqueKey: "exclusive:dapital" }),
      { resourceClass: "render-heavy", resourceUnits: 8, priority: 90 },
    );
    assert.deepEqual(
      normalizeVpsSchedulerTaskEnvelope({ ...common, label: "Cluely batch", command: "render --company=cluely" }),
      { resourceClass: "render-heavy", resourceUnits: 8, priority: 80 },
    );
  });

  it("starts at most one Exclusive per tick even when policy allows sixteen units", () => {
    const timestamp = "2026-07-08T00:00:00.000Z";
    const exclusive = (id: string, priority: number): VpsScheduledTask => ({
      id,
      label: id,
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority,
      command: "true",
      cwd: "/tmp",
      status: "queued",
      attempts: 0,
      maxAttempts: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    // Operator 2026-07-19: two exclusive batches may run in parallel by
    // default; the historical single-batch mutex stays reachable via env.
    const plan = planVpsSchedulerStarts({
      tasks: [exclusive("cluely", 80), exclusive("dapital", 90)],
      snapshot: snapshot(),
      policy: {
        ...policy,
        maxRunningHeavyTasks: 2,
        maxRunningResourceUnits: 16,
        maxStartsPerTick: 2,
      },
    });
    assert.deepEqual(plan.startTaskIds, ["dapital", "cluely"]);
    assert.deepEqual(plan.holds, []);

    process.env.VPS_SCHEDULER_MAX_EXCLUSIVE_BATCHES = "1";
    try {
      const single = planVpsSchedulerStarts({
        tasks: [exclusive("cluely", 80), exclusive("dapital", 90)],
        snapshot: snapshot(),
        policy: {
          ...policy,
          maxRunningHeavyTasks: 2,
          maxRunningResourceUnits: 16,
          maxStartsPerTick: 2,
        },
      });
      assert.deepEqual(single.startTaskIds, ["dapital"]);
      assert.match(single.holds[0]?.reason ?? "", /another managed exclusive batch/);
    } finally {
      delete process.env.VPS_SCHEDULER_MAX_EXCLUSIVE_BATCHES;
    }
  });

  it("blocks a queued Exclusive while a managed supply-stage Exclusive is running", () => {
    const timestamp = "2026-07-08T00:00:00.000Z";
    const running: VpsScheduledTask = {
      id: "dapital-running", label: "Dapital supply", kind: "exclusive-batch", resourceClass: "render-heavy",
      resourceUnits: 8, priority: 90, command: "true", cwd: "/tmp", status: "running",
      attempts: 1, maxAttempts: 1, createdAt: timestamp, updatedAt: timestamp,
    };
    const queued: VpsScheduledTask = {
      ...running,
      id: "cluely-queued",
      label: "Cluely supply",
      priority: 80,
      status: "queued",
      attempts: 0,
    };
    process.env.VPS_SCHEDULER_MAX_EXCLUSIVE_BATCHES = "1";
    try {
      const plan = planVpsSchedulerStarts({
        tasks: [running, queued],
        snapshot: snapshot(),
        policy: {
          ...policy,
          maxRunningHeavyTasks: 2,
          maxRunningResourceUnits: 16,
          maxStartsPerTick: 2,
        },
      });
      assert.deepEqual(plan.startTaskIds, []);
      assert.deepEqual(plan.holds.map((item) => item.taskId), ["cluely-queued"]);
    } finally {
      delete process.env.VPS_SCHEDULER_MAX_EXCLUSIVE_BATCHES;
    }

    // Default posture (max 2): the second batch starts alongside the first.
    const parallel = planVpsSchedulerStarts({
      tasks: [running, queued],
      snapshot: snapshot(),
      policy: {
        ...policy,
        maxRunningHeavyTasks: 2,
        maxRunningResourceUnits: 16,
        maxStartsPerTick: 2,
      },
    });
    assert.deepEqual(parallel.startTaskIds, ["cluely-queued"]);
  });

  it("keeps a malformed stale lock fail-closed instead of guessing that its owner died", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-malformed-lock-"));
    const statePath = path.join(testDir, "state.json");
    const lockDir = `${statePath}.lock`;
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    try {
      await mkdir(lockDir);
      const staleTime = new Date(Date.now() - 10 * 60 * 1000);
      await utimes(lockDir, staleTime, staleTime);
      await assert.rejects(
        withVpsSchedulerLock(async () => undefined),
        /already running/,
      );
      assert.equal((await stat(lockDir)).isDirectory(), true);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("serializes concurrent contenders and never steals a stale heartbeat from the exact live owner", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-live-lock-"));
    const statePath = path.join(testDir, "state.json");
    const lockDir = `${statePath}.lock`;
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    let entered!: () => void;
    let leave!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
    const leavePromise = new Promise<void>((resolve) => { leave = resolve; });
    try {
      const first = withVpsSchedulerLock(async () => {
        entered();
        await leavePromise;
      }, { heartbeatMs: 40_000 });
      await enteredPromise;

      const ownerBefore = await readFile(path.join(lockDir, "owner"), "utf8");
      const staleTime = new Date(Date.now() - 10 * 60 * 1000);
      await utimes(path.join(lockDir, "heartbeat"), staleTime, staleTime);
      await assert.rejects(
        withVpsSchedulerLock(async () => undefined),
        /already running/,
      );
      assert.equal(await readFile(path.join(lockDir, "owner"), "utf8"), ownerBefore);

      leave();
      await first;
      await assert.rejects(access(lockDir));
    } finally {
      leave?.();
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("heartbeats a held scheduler lock and takes over only an exact stale dead owner", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-dead-lock-"));
    const statePath = path.join(testDir, "state.json");
    const lockDir = `${statePath}.lock`;
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    try {
      await withVpsSchedulerLock(async () => {
        const before = (await stat(path.join(lockDir, "heartbeat"))).mtimeMs;
        await new Promise((resolve) => setTimeout(resolve, 90));
        const after = (await stat(path.join(lockDir, "heartbeat"))).mtimeMs;
        assert.ok(after > before, "the live owner must refresh its heartbeat");
      }, { heartbeatMs: 25 });

      const deadToken = randomUUID();
      const deadPid = 2_147_483_647;
      await mkdir(lockDir);
      await writeFile(
        path.join(lockDir, "owner"),
        await schedulerOwnerReceipt(deadToken, deadPid, false),
      );
      await writeFile(path.join(lockDir, "heartbeat"), `${deadToken}\n`);
      const staleTime = new Date(Date.now() - 10 * 60 * 1000);
      await utimes(path.join(lockDir, "heartbeat"), staleTime, staleTime);

      await withVpsSchedulerLock(async () => {
        const replacement = JSON.parse(await readFile(path.join(lockDir, "owner"), "utf8")) as {
          token?: string;
        };
        assert.notEqual(replacement.token, deadToken);
      });
      await assert.rejects(access(lockDir));
      assert.equal(
        (await readdir(testDir)).some((entry) => entry.includes(".stale-")),
        false,
      );
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("does not let an old owner release a replacement lock at the same path", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-owner-release-"));
    const statePath = path.join(testDir, "state.json");
    const lockDir = `${statePath}.lock`;
    const movedLockDir = `${lockDir}.moved`;
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    try {
      let copiedOwner = "";
      let copiedToken = "";
      await withVpsSchedulerLock(async () => {
        copiedOwner = await readFile(path.join(lockDir, "owner"), "utf8");
        copiedToken = (JSON.parse(copiedOwner) as { token: string }).token;
        await rename(lockDir, movedLockDir);
        await mkdir(lockDir);
        // Copying the token is not enough to defeat the inode generation
        // check: the old owner must leave this replacement untouched.
        await writeFile(path.join(lockDir, "owner"), copiedOwner);
        await writeFile(path.join(lockDir, "heartbeat"), `${copiedToken}\n`);
      }, { heartbeatMs: 40_000 });

      assert.equal(await readFile(path.join(lockDir, "owner"), "utf8"), copiedOwner);
      assert.equal((await stat(lockDir)).isDirectory(), true);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("creates the scheduler-state parent before locking a fresh runtime", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-fresh-"));
    const statePath = path.join(testDir, "nested", "history", "state.json");
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    try {
      await withVpsSchedulerLock(async () => {
        assert.equal((await stat(`${statePath}.lock`)).isDirectory(), true);
      });
      await assert.rejects(access(`${statePath}.lock`));
      assert.equal((await stat(path.dirname(statePath))).isDirectory(), true);
      await writeVpsSchedulerState({
        version: 1,
        updatedAt: "2026-07-13T00:00:00.000Z",
        tasks: [],
        events: [],
      });
      assert.equal((await stat(statePath)).mode & 0o777, 0o600);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("safely derives only the missing policy units from the legacy production schema", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-legacy-units-"));
    const statePath = path.join(testDir, "state.json");
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    const timestamp = "2026-07-09T09:45:34.054Z";
    const legacyTask = {
      id: "exclusive-batch-mrca86uw-37xu5t",
      label: "Legacy Dapital batch",
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      priority: 40,
      command: "pnpm render --company dapital",
      cwd: testDir,
      status: "completed",
      uniqueKey: "legacy-exclusive",
      unitName: "parkourforge-scheduled-exclusive-batch-mrca86uw-37xu5t",
      attempts: 1,
      maxAttempts: 1,
      createdAt: "2026-07-08T16:18:25.592Z",
      updatedAt: timestamp,
      startedAt: "2026-07-09T09:28:33.627Z",
      finishedAt: timestamp,
    };
    try {
      await writeFile(statePath, JSON.stringify({
        version: 1,
        updatedAt: timestamp,
        tasks: [legacyTask],
        events: [],
      }));
      const state = await readVpsSchedulerState();
      assert.equal(state.tasks[0]?.resourceUnits, 8);
      assert.equal(state.tasks[0]?.priority, 90);
      assert.equal(state.tasks[0]?.status, "completed");
      assert.equal(state.tasks[0]?.unitName, legacyTask.unitName);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("fails closed without launching when persisted scheduler state is corrupt", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-corrupt-"));
    const statePath = path.join(testDir, "state.json");
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    const corruptState = "{not valid scheduler json";
    let snapshotCalls = 0;
    let launchCalls = 0;
    try {
      await writeFile(statePath, corruptState);
      await assert.rejects(
        tickVpsRenderScheduler(policy, {
          collectResourceSnapshot: async () => {
            snapshotCalls += 1;
            return snapshot();
          },
          launchTaskAttempt: async () => {
            launchCalls += 1;
          },
        }),
        /scheduler state .* invalid JSON/i,
      );
      assert.equal(snapshotCalls, 0, "resource collection must happen only after durable state is accepted");
      assert.equal(launchCalls, 0, "corrupt state must never be replaced and relaunched as an empty queue");
      assert.equal(await readFile(statePath, "utf8"), corruptState);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("rejects schema-valid JSON with ambiguous task identity before read, tick, or task actions", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const previousPath = process.env.PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-schema-"));
    const statePath = path.join(testDir, "state.json");
    const fakeBin = path.join(testDir, "bin");
    const systemctlMarker = path.join(testDir, "systemctl-called");
    await mkdir(fakeBin);
    const fakeSystemctl = path.join(fakeBin, "systemctl");
    await writeFile(fakeSystemctl, [
      "#!/bin/sh",
      `printf called >> ${JSON.stringify(systemctlMarker)}`,
      "exit 99",
      "",
    ].join("\n"));
    await chmod(fakeSystemctl, 0o755);
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = statePath;
    process.env.PATH = `${fakeBin}:${previousPath ?? ""}`;
    const timestamp = "2026-07-13T00:00:00.000Z";
    const baseTask: VpsScheduledTask = {
      id: "state-schema-task",
      label: "State schema paid task",
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority: 90,
      command: "paid-command-must-not-run",
      cwd: testDir,
      status: "queued",
      attempts: 0,
      maxAttempts: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const invalidTasks: Array<{ label: string; task: VpsScheduledTask }> = [
      {
        label: "running task without a unit name",
        task: {
          ...baseTask,
          status: "running",
          attempts: 1,
          startedAt: timestamp,
        },
      },
      {
        label: "queued task retaining its legacy unit",
        task: {
          ...baseTask,
          status: "queued",
          attempts: 1,
          unitName: "parkourforge-scheduled-state-schema-task",
          startedAt: timestamp,
        },
      },
      {
        label: "running task claiming another task's unit",
        task: {
          ...baseTask,
          status: "running",
          attempts: 1,
          unitName: "parkourforge-scheduled-another-task-a1-known",
          startedAt: timestamp,
        },
      },
    ];
    let snapshotCalls = 0;
    let launchCalls = 0;
    let systemdReads = 0;
    try {
      for (const invalid of invalidTasks) {
        const raw = JSON.stringify({
          version: 1,
          updatedAt: timestamp,
          tasks: [invalid.task],
          events: [],
        });
        await writeFile(statePath, raw);

        await assert.rejects(
          readVpsSchedulerState(),
          /scheduler state .* malformed/i,
          invalid.label,
        );
        await assert.rejects(
          tickVpsRenderScheduler(policy, {
            collectResourceSnapshot: async () => {
              snapshotCalls += 1;
              return snapshot();
            },
            launchTaskAttempt: async () => {
              launchCalls += 1;
            },
            readSystemdUnit: async () => {
              systemdReads += 1;
              return {};
            },
          }),
          /scheduler state .* malformed/i,
          invalid.label,
        );
        await assert.rejects(
          updateVpsSchedulerTask({ taskId: baseTask.id, action: "cancel" }),
          /scheduler state .* malformed/i,
          invalid.label,
        );
        assert.equal(await readFile(statePath, "utf8"), raw, invalid.label);
      }

      assert.equal(snapshotCalls, 0);
      assert.equal(launchCalls, 0);
      assert.equal(systemdReads, 0);
      await assert.rejects(access(systemctlMarker));
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      if (previousPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = previousPath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("requires an exact loaded/success/zero systemd result before completing a task", () => {
    assert.deepEqual(
      classifyVpsSystemdUnit({ LoadState: "loaded", ActiveState: "active" }),
      { state: "running" },
    );
    assert.deepEqual(
      classifyVpsSystemdUnit({
        LoadState: "loaded",
        ActiveState: "inactive",
        Result: "success",
        ExecMainStatus: "0",
      }),
      { state: "completed" },
    );
    assert.deepEqual(
      classifyVpsSystemdUnit({
        LoadState: "loaded",
        ActiveState: "inactive",
        Result: "exit-code",
        ExecMainStatus: "0",
      }),
      {
        state: "failed",
        interrupted: false,
        reason: "systemd result=exit-code status=0",
      },
    );
    assert.deepEqual(
      classifyVpsSystemdUnit({
        LoadState: "not-found",
        ActiveState: "inactive",
        Result: "success",
        ExecMainStatus: "0",
      }),
      {
        state: "failed",
        interrupted: true,
        reason: "systemd unit interrupted/lost (load=not-found)",
      },
    );
  });

  it("uses a unique attempt-scoped transient unit and asks systemd to collect it", () => {
    const first = vpsSchedulerUnitNameForTask("dapital/resume", 1, "nonce-one");
    const resumed = vpsSchedulerUnitNameForTask("dapital/resume", 2, "nonce-two");
    assert.notEqual(first, resumed);
    assert.match(first, /dapital-resume-a1-nonce-one$/);
    assert.match(resumed, /dapital-resume-a2-nonce-two$/);

    const args = vpsSchedulerSystemdRunArgs({
      label: "Dapital canary",
      cwd: "/data/parkourforge/current/apps/web",
      command: "pnpm render",
    }, resumed, 2);
    assert.equal(args[args.indexOf("--unit") + 1], resumed);
    assert.ok(args.includes("--collect"));
    const systemdProperties = args.filter((_, index) => args[index - 1] === "--property");
    assert.deepEqual(systemdProperties, [
      "EnvironmentFile=/opt/parkourforge/.env.local",
      "EnvironmentFile=/opt/parkourforge-current/deploy/systemd/parkourforge-runtime.env",
      "OOMScoreAdjust=500",
      "Nice=5",
      "Restart=no",
    ]);
    assert.equal(systemdProperties.some((property) => property.startsWith("Environment=")), false);
    assert.deepEqual(args.slice(-3, -1), ["/bin/bash", "-lc"]);
    assert.match(args.at(-1) ?? "", /\/bin\/bash -lc 'pnpm render'/);
    assert.throws(
      () => vpsSchedulerCompletionReceiptPath("parkourforge-scheduled-../../outside"),
      /scheduler-generated systemd unit name/,
    );
  });

  it("writes an atomic durable receipt even when the task command exits its shell", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-receipt-"));
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(testDir, "state.json");
    const unitName = vpsSchedulerUnitNameForTask("exit-command", 3, "receipt-test");
    try {
      const args = vpsSchedulerSystemdRunArgs({
        label: "Receipt test",
        cwd: testDir,
        command: "printf 'sensitive-task-output' >/dev/null; exit 0",
      }, unitName, 3);
      const wrapper = args.at(-1) ?? "";
      assert.ok(
        wrapper.indexOf('/bin/sync -f "$receipt_tmp"') < wrapper.indexOf("mv -f --"),
        "receipt contents must be synced before the atomic rename",
      );
      assert.ok(
        wrapper.lastIndexOf("/bin/sync -f") > wrapper.indexOf("mv -f --"),
        "receipt directory must be synced after the atomic rename",
      );
      await execFileAsync(args.at(-3) ?? "", args.slice(-2));

      const receiptPath = vpsSchedulerCompletionReceiptPath(unitName);
      const raw = await readFile(receiptPath, "utf8");
      assert.equal((await stat(receiptPath)).mode & 0o777, 0o600);
      assert.doesNotMatch(raw, /sensitive-task-output|"command"/);
      assert.deepEqual(JSON.parse(raw), {
        version: 1,
        unitName,
        attempt: 3,
        exitCode: 0,
        finishedAt: JSON.parse(raw).finishedAt,
      });
      assert.equal((await readVpsSchedulerCompletionReceipt(unitName, 3)).state, "valid");
      assert.equal(
        (await readdir(path.dirname(receiptPath))).some((name) =>
          name.startsWith(`${path.basename(receiptPath)}.tmp`)
        ),
        false,
      );
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("prefers a valid receipt over a collected or contradictory systemd unit", () => {
    const unitName = vpsSchedulerUnitNameForTask("receipt-priority", 2, "known");
    const receipt = (exitCode: number) => parseVpsSchedulerCompletionReceipt(JSON.stringify({
      version: 1,
      unitName,
      attempt: 2,
      exitCode,
      finishedAt: "2026-07-13T00:00:00.000Z",
    }), { unitName, attempt: 2 });

    assert.deepEqual(
      classifyVpsSchedulerAttempt({ LoadState: "not-found", ActiveState: "inactive" }, receipt(0)),
      { state: "completed" },
    );
    assert.deepEqual(
      classifyVpsSchedulerAttempt({
        LoadState: "loaded",
        ActiveState: "inactive",
        Result: "success",
        ExecMainStatus: "0",
      }, receipt(17)),
      {
        state: "failed",
        interrupted: false,
        reason: "task command exited with status 17",
      },
    );
  });

  it("persists attempt identity before launch and reconciles an ambiguous handoff without relaunching", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-precommit-"));
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(testDir, "state.json");
    const timestamp = "2026-07-13T00:00:00.000Z";
    const task: VpsScheduledTask = {
      id: "precommit-paid-task",
      label: "Precommit paid task",
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority: 90,
      command: "paid-command-must-not-repeat",
      cwd: testDir,
      status: "queued",
      attempts: 0,
      maxAttempts: 2,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    let launchCalls = 0;
    try {
      await writeVpsSchedulerState({
        version: 1,
        updatedAt: timestamp,
        tasks: [task],
        events: [],
      });

      const firstTick = await tickVpsRenderScheduler(
        {
          ...policy,
          maxRunningResourceUnits: 8,
          maxStartsPerTick: 1,
        },
        {
          collectResourceSnapshot: async () => snapshot(),
          launchTaskAttempt: async (preparedTask) => {
            launchCalls += 1;
            const persisted = (await readVpsSchedulerState()).tasks[0];
            assert.equal(persisted?.status, "running");
            assert.equal(persisted?.attempts, 1);
            assert.equal(persisted?.unitName, preparedTask.unitName);
            assert.match(persisted?.unitName ?? "", /precommit-paid-task-a1-/);

            const receiptPath = vpsSchedulerCompletionReceiptPath(preparedTask.unitName!);
            await mkdir(path.dirname(receiptPath), { recursive: true });
            await writeFile(receiptPath, JSON.stringify({
              version: 1,
              unitName: preparedTask.unitName,
              attempt: preparedTask.attempts,
              exitCode: 0,
              finishedAt: "2026-07-13T00:01:00.000Z",
            }));
            throw new Error("systemd-run client disconnected after manager accepted unit");
          },
        },
      );
      assert.equal(launchCalls, 1);
      assert.equal(firstTick.state.tasks[0]?.status, "running");
      assert.match(firstTick.state.tasks[0]?.lastError ?? "", /launch outcome uncertain/);

      const secondTick = await tickVpsRenderScheduler(
        {
          ...policy,
          maxRunningResourceUnits: 8,
          maxStartsPerTick: 1,
        },
        {
          collectResourceSnapshot: async () => snapshot(),
          launchTaskAttempt: async () => {
            launchCalls += 1;
          },
        },
      );
      assert.equal(launchCalls, 1, "a persisted ambiguous attempt must never be launched twice");
      assert.equal(secondTick.state.tasks[0]?.status, "completed");
      assert.equal(secondTick.state.tasks[0]?.attempts, 1);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("preserves a running task when systemd reconciliation fails transiently", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-systemd-error-"));
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(testDir, "state.json");
    const timestamp = "2026-07-13T00:00:00.000Z";
    const unitName = vpsSchedulerUnitNameForTask("running-paid-task", 1, "live-attempt");
    const task: VpsScheduledTask = {
      id: "running-paid-task",
      label: "Running paid task",
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority: 90,
      command: "paid-command-must-not-repeat",
      cwd: testDir,
      status: "running",
      attempts: 1,
      maxAttempts: 2,
      unitName,
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
    };
    let snapshotCalls = 0;
    let launchCalls = 0;
    try {
      await writeVpsSchedulerState({
        version: 1,
        updatedAt: timestamp,
        tasks: [task],
        events: [],
      });

      await assert.rejects(
        tickVpsRenderScheduler(policy, {
          readSystemdUnit: async () => {
            throw new Error("transient D-Bus connection failure");
          },
          collectResourceSnapshot: async () => {
            snapshotCalls += 1;
            return snapshot();
          },
          launchTaskAttempt: async () => {
            launchCalls += 1;
          },
        }),
        /transient D-Bus connection failure/,
      );

      await assert.rejects(
        tickVpsRenderScheduler(policy, {
          readSystemdUnit: async () => ({
            LoadState: "loaded",
            ActiveState: "inactive",
          }),
          collectResourceSnapshot: async () => {
            snapshotCalls += 1;
            return snapshot();
          },
          launchTaskAttempt: async () => {
            launchCalls += 1;
          },
        }),
        /systemctl returned incomplete state/i,
      );

      assert.equal(snapshotCalls, 0, "resource collection must wait for authoritative reconciliation");
      assert.equal(launchCalls, 0, "an unreconciled running command must never be relaunched");
      const persisted = (await readVpsSchedulerState()).tasks[0];
      assert.equal(persisted?.status, "running");
      assert.equal(persisted?.attempts, 1);
      assert.equal(persisted?.unitName, unitName);
      assert.equal(persisted?.finishedAt, undefined);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("keeps an invalid receipt reserved and does not launch the next paid task", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-invalid-receipt-"));
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(testDir, "state.json");
    const timestamp = "2026-07-13T00:00:00.000Z";
    const unitName = vpsSchedulerUnitNameForTask("running-invalid-receipt", 1, "known");
    const running: VpsScheduledTask = {
      id: "running-invalid-receipt",
      label: "Running paid task with uncertain receipt",
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority: 90,
      command: "paid-command-one",
      cwd: testDir,
      status: "running",
      attempts: 1,
      maxAttempts: 1,
      unitName,
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
    };
    const queued: VpsScheduledTask = {
      ...running,
      id: "queued-after-invalid-receipt",
      label: "Must remain queued",
      command: "paid-command-two",
      status: "queued",
      attempts: 0,
      unitName: undefined,
      startedAt: undefined,
      priority: 80,
    };
    let launchCalls = 0;
    let systemdReads = 0;
    try {
      await writeVpsSchedulerState({
        version: 1,
        updatedAt: timestamp,
        tasks: [running, queued],
        events: [],
      });
      const receiptPath = vpsSchedulerCompletionReceiptPath(unitName);
      await mkdir(path.dirname(receiptPath), { recursive: true });
      await writeFile(receiptPath, "{malformed receipt");

      const result = await tickVpsRenderScheduler(
        { ...policy, maxRunningResourceUnits: 8, maxStartsPerTick: 1 },
        {
          readSystemdUnit: async () => {
            systemdReads += 1;
            return {};
          },
          collectResourceSnapshot: async () => snapshot(),
          launchTaskAttempt: async () => {
            launchCalls += 1;
          },
        },
      );

      assert.equal(systemdReads, 0, "an invalid receipt is already uncertain and must not be overridden");
      assert.equal(launchCalls, 0);
      assert.equal(result.state.tasks[0]?.status, "running");
      assert.match(result.state.tasks[0]?.lastError ?? "", /outcome uncertain.*invalid completion receipt/i);
      assert.equal(result.state.tasks[1]?.status, "queued");
      const persisted = await readVpsSchedulerState();
      assert.equal(persisted.tasks[0]?.status, "running");
      assert.equal(persisted.tasks[1]?.attempts, 0);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("keeps a running task reserved when cancellation cannot prove its unit stopped", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const previousPath = process.env.PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-cancel-failure-"));
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(testDir, "state.json");
    const fakeBin = path.join(testDir, "bin");
    await mkdir(fakeBin);
    const fakeSystemctl = path.join(fakeBin, "systemctl");
    await writeFile(fakeSystemctl, [
      "#!/bin/sh",
      "if [ \"$1\" = show ]; then",
      "  printf '%s\\n' 'LoadState=loaded' 'ActiveState=active' 'SubState=running' 'Result=success' 'ExecMainStatus=0'",
      "  exit 0",
      "fi",
      "if [ \"$1\" = stop ]; then exit 17; fi",
      "exit 99",
      "",
    ].join("\n"));
    await chmod(fakeSystemctl, 0o755);
    process.env.PATH = `${fakeBin}:${previousPath ?? ""}`;
    const timestamp = "2026-07-13T00:00:00.000Z";
    const unitName = vpsSchedulerUnitNameForTask("cancel-stop-failure", 1, "known");
    const running: VpsScheduledTask = {
      id: "cancel-stop-failure",
      label: "Running paid task whose stop fails",
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority: 90,
      command: "paid-command-must-remain-reserved",
      cwd: testDir,
      status: "running",
      attempts: 1,
      maxAttempts: 1,
      unitName,
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
    };
    try {
      await writeVpsSchedulerState({
        version: 1,
        updatedAt: timestamp,
        tasks: [running],
        events: [],
      });

      await assert.rejects(
        updateVpsSchedulerTask({ taskId: running.id, action: "cancel" }),
        /Command failed|exit code|systemctl/i,
      );

      const persisted = (await readVpsSchedulerState()).tasks[0];
      assert.equal(persisted?.status, "running");
      assert.equal(persisted?.unitName, unitName);
      assert.equal(persisted?.finishedAt, undefined);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      if (previousPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = previousPath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("fails the tick closed when process discovery is unavailable", async () => {
    const previousStatePath = process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
    const testDir = await mkdtemp(path.join(os.tmpdir(), "parkourforge-scheduler-ps-failure-"));
    process.env.VPS_RENDER_SCHEDULER_STATE_PATH = path.join(testDir, "state.json");
    const timestamp = "2026-07-13T00:00:00.000Z";
    const task: VpsScheduledTask = {
      id: "queued-while-ps-fails",
      label: "Queued paid task",
      kind: "exclusive-batch",
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority: 90,
      command: "paid-command-must-not-start",
      cwd: testDir,
      status: "queued",
      attempts: 0,
      maxAttempts: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    let launchCalls = 0;
    const collectWithFailedPs = () => collectVpsResourceSnapshot({
      runCommand: async (command) => {
        if (command === "df") {
          return {
            stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 104857600 1024 104856576 1% /\n",
          };
        }
        throw new Error("ps process discovery unavailable");
      },
    });
    try {
      await writeVpsSchedulerState({
        version: 1,
        updatedAt: timestamp,
        tasks: [task],
        events: [],
      });
      await assert.rejects(
        tickVpsRenderScheduler(policy, {
          collectResourceSnapshot: collectWithFailedPs,
          launchTaskAttempt: async () => {
            launchCalls += 1;
          },
        }),
        /ps process discovery unavailable/,
      );
      assert.equal(launchCalls, 0);
      const persisted = (await readVpsSchedulerState()).tasks[0];
      assert.equal(persisted?.status, "queued");
      assert.equal(persisted?.attempts, 0);
      assert.equal(persisted?.unitName, undefined);
    } finally {
      if (previousStatePath === undefined) {
        delete process.env.VPS_RENDER_SCHEDULER_STATE_PATH;
      } else {
        process.env.VPS_RENDER_SCHEDULER_STATE_PATH = previousStatePath;
      }
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it("rejects a successful but blank or unparseable process snapshot", async () => {
    for (const stdout of ["", "PID COMMAND\nnot-a-process-row\n"]) {
      await assert.rejects(
        collectVpsResourceSnapshot({
          runCommand: async (command) => ({
            stdout: command === "df"
              ? "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 104857600 1024 104856576 1% /\n"
              : stdout,
          }),
        }),
        /no parseable process rows/i,
      );
    }
  });

  it("counts stored batch wrappers as active render and Exclusive processes", async () => {
    const resources = await collectVpsResourceSnapshot({
      runCommand: async (command) => ({
        stdout: command === "df"
          ? "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 104857600 1024 104856576 1% /\n"
          : [
              "  101 node /opt/parkourforge/apps/web/lib/dapitalClientBatch.ts --run-supply=/data/run-a",
              "  102 node /opt/parkourforge/apps/web/lib/dapitalClientBatch.ts --run-batch=/data/run-b",
              "  103 node /opt/parkourforge/apps/web/scripts/cli-render-batch.ts --execute",
              "  104 /sbin/init",
            ].join("\n"),
      }),
    });
    assert.deepEqual(resources.activeRenderPids, [101, 102]);
    assert.deepEqual(resources.activeExclusiveBatchPids, [101, 102, 103]);
  });

  it("counts exclusive queue per-job runners but never the resident claimer", async () => {
    const resources = await collectVpsResourceSnapshot({
      runCommand: async (command) => ({
        stdout: command === "df"
          ? "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 104857600 1024 104856576 1% /\n"
          : [
              "  201 node --conditions=react-server --import tsx"
                + " /opt/parkourforge-current/apps/web/scripts/render-one-exclusive.ts --job=42",
              // The resident claimer is a permanent daemon: counting it would
              // hold the admission gate and deploy idle proof busy forever.
              "  202 node --conditions=react-server --import tsx"
                + " /opt/parkourforge-current/apps/web/scripts/exclusive-worker.ts",
              "  203 /usr/local/bin/pnpm exec tsx scripts/render-one-exclusive.ts --job=43",
              "  204 /sbin/init",
            ].join("\n"),
      }),
    });
    assert.deepEqual(resources.activeRenderPids, [201]);
    assert.deepEqual(resources.activeExclusiveBatchPids, [201]);
  });

  it("fails closed for malformed or mismatched receipts", () => {
    const unitName = vpsSchedulerUnitNameForTask("bad-receipt", 1, "known");
    const systemdSuccess = {
      LoadState: "loaded",
      ActiveState: "inactive",
      Result: "success",
      ExecMainStatus: "0",
    };
    const malformed = parseVpsSchedulerCompletionReceipt("{bad json", { unitName, attempt: 1 });
    assert.deepEqual(
      classifyVpsSchedulerAttempt(systemdSuccess, malformed),
      {
        state: "running",
        reason: "attempt outcome uncertain: invalid completion receipt (receipt is not valid JSON)",
      },
    );

    const injectedField = parseVpsSchedulerCompletionReceipt(JSON.stringify({
      version: 1,
      unitName,
      attempt: 1,
      exitCode: 0,
      finishedAt: "2026-07-13T00:00:00.000Z",
      command: "do not persist me",
    }), { unitName, attempt: 1 });
    assert.equal(injectedField.state, "invalid");
    assert.equal(
      classifyVpsSchedulerAttempt(systemdSuccess, injectedField).state,
      "running",
    );

    const mismatchedAttempt = parseVpsSchedulerCompletionReceipt(JSON.stringify({
      version: 1,
      unitName,
      attempt: 2,
      exitCode: 0,
      finishedAt: "2026-07-13T00:00:00.000Z",
    }), { unitName, attempt: 1 });
    assert.deepEqual(mismatchedAttempt, {
      state: "invalid",
      reason: "receipt attempt does not match the running attempt",
    });

    assert.deepEqual(
      classifyVpsSchedulerAttempt(
        { LoadState: "not-found", ActiveState: "inactive" },
        { state: "missing" },
      ),
      {
        state: "failed",
        interrupted: true,
        reason: "systemd unit interrupted/lost (load=not-found)",
      },
    );
  });
});
