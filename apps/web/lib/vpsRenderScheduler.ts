import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type VpsScheduledTaskStatus = "queued" | "running" | "completed" | "failed";
export type VpsScheduledTaskKind = "exclusive-batch" | "remix" | "growth" | "generic";
export type VpsScheduledTaskResourceClass = "render-heavy" | "light";

export type VpsScheduledTask = {
  id: string;
  label: string;
  kind: VpsScheduledTaskKind;
  resourceClass: VpsScheduledTaskResourceClass;
  priority: number;
  command: string;
  cwd: string;
  status: VpsScheduledTaskStatus;
  uniqueKey?: string;
  unitName?: string;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  runAfter?: string;
  startedAt?: string;
  finishedAt?: string;
  lastError?: string;
};

export type VpsSchedulerEvent = {
  timestamp: string;
  level: "info" | "warn" | "error";
  message: string;
  taskId?: string;
};

export type VpsSchedulerState = {
  version: 1;
  updatedAt: string;
  tasks: VpsScheduledTask[];
  events: VpsSchedulerEvent[];
};

export type VpsResourceSnapshot = {
  checkedAt: string;
  load1: number;
  load5: number;
  load15: number;
  cpuCount: number;
  memAvailableGb: number;
  memTotalGb: number;
  diskAvailableGb: number;
  diskTotalGb: number;
  diskUsedPercent: number;
  activeRenderPids: number[];
  activeRemotionPids: number[];
  activeExclusiveBatchPids: number[];
};

export type VpsSchedulerPolicy = {
  minAvailableMemGb: number;
  minAvailableDiskGb: number;
  maxDiskUsedPercent: number;
  maxLoad1: number;
  maxActiveRenderProcesses: number;
  maxRunningHeavyTasks: number;
  blockExclusiveWhileAnyExclusiveRuns: boolean;
};

export type VpsSchedulerDecision =
  | { ok: true }
  | { ok: false; reason: string };

export const DEFAULT_VPS_SCHEDULER_POLICY: VpsSchedulerPolicy = {
  minAvailableMemGb: Number(process.env.VPS_SCHEDULER_MIN_AVAILABLE_GB ?? 12),
  minAvailableDiskGb: Number(process.env.VPS_SCHEDULER_MIN_AVAILABLE_DISK_GB ?? 30),
  maxDiskUsedPercent: Number(process.env.VPS_SCHEDULER_MAX_DISK_USED_PERCENT ?? 82),
  maxLoad1: Number(process.env.VPS_SCHEDULER_MAX_LOAD1 ?? Math.max(8, os.cpus().length * 1.5)),
  maxActiveRenderProcesses: Number(process.env.VPS_SCHEDULER_MAX_ACTIVE_RENDER_PROCESSES ?? 2),
  maxRunningHeavyTasks: Number(process.env.VPS_SCHEDULER_MAX_HEAVY_TASKS ?? 1),
  blockExclusiveWhileAnyExclusiveRuns: process.env.VPS_SCHEDULER_BLOCK_EXCLUSIVE_BATCHES !== "0",
};

const MAX_EVENTS = 200;
const LOCK_STALE_MS = 2 * 60 * 1000;

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function vpsSchedulerStatePath(): string {
  const generatedDir = process.env.GENERATED_DIR?.trim() ||
    path.join(process.env.HOME ?? process.cwd(), "Movies", "InterviewPeterTool");
  return process.env.VPS_RENDER_SCHEDULER_STATE_PATH?.trim() ||
    path.join(generatedDir, "history", "vps-render-scheduler.json");
}

function schedulerLockDir(): string {
  return `${vpsSchedulerStatePath()}.lock`;
}

function emptyState(): VpsSchedulerState {
  return { version: 1, updatedAt: nowIso(), tasks: [], events: [] };
}

function addEvent(
  state: VpsSchedulerState,
  event: Omit<VpsSchedulerEvent, "timestamp">,
): VpsSchedulerState {
  return {
    ...state,
    updatedAt: nowIso(),
    events: [{ timestamp: nowIso(), ...event }, ...state.events].slice(0, MAX_EVENTS),
  };
}

export async function readVpsSchedulerState(): Promise<VpsSchedulerState> {
  try {
    const parsed = JSON.parse(await readFile(vpsSchedulerStatePath(), "utf8")) as VpsSchedulerState;
    return {
      version: 1,
      updatedAt: parsed.updatedAt ?? nowIso(),
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      events: Array.isArray(parsed.events) ? parsed.events : [],
    };
  } catch {
    return emptyState();
  }
}

export async function writeVpsSchedulerState(state: VpsSchedulerState): Promise<void> {
  const filePath = vpsSchedulerStatePath();
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, JSON.stringify({ ...state, updatedAt: nowIso() }, null, 2));
  await rename(tempPath, filePath);
}

async function acquireSchedulerLock(): Promise<() => Promise<void>> {
  const lockDir = schedulerLockDir();
  try {
    await mkdir(lockDir);
  } catch {
    const ageMs = Date.now() - await readFile(path.join(lockDir, "created-at"), "utf8")
      .then((value) => Date.parse(value))
      .catch(() => 0);
    if (ageMs < LOCK_STALE_MS) {
      throw new Error("VPS render scheduler is already running.");
    }
    await rm(lockDir, { recursive: true, force: true });
    await mkdir(lockDir);
  }
  await writeFile(path.join(lockDir, "created-at"), nowIso());
  return async () => {
    await rm(lockDir, { recursive: true, force: true });
  };
}

export async function withVpsSchedulerLock<T>(fn: () => Promise<T>): Promise<T> {
  const release = await acquireSchedulerLock();
  try {
    return await fn();
  } finally {
    await release();
  }
}

export function evaluateVpsSchedulerGate(
  snapshot: VpsResourceSnapshot,
  policy: VpsSchedulerPolicy,
  task: Pick<VpsScheduledTask, "kind" | "resourceClass">,
  runningManagedHeavyTasks: number,
): VpsSchedulerDecision {
  if (task.resourceClass === "light") {
    return { ok: true };
  }
  if (snapshot.memAvailableGb < policy.minAvailableMemGb) {
    return {
      ok: false,
      reason: `available RAM ${snapshot.memAvailableGb.toFixed(1)}GB < ${policy.minAvailableMemGb}GB`,
    };
  }
  if (snapshot.diskAvailableGb < policy.minAvailableDiskGb) {
    return {
      ok: false,
      reason: `available disk ${snapshot.diskAvailableGb.toFixed(1)}GB < ${policy.minAvailableDiskGb}GB`,
    };
  }
  if (snapshot.diskUsedPercent > policy.maxDiskUsedPercent) {
    return {
      ok: false,
      reason: `disk used ${snapshot.diskUsedPercent}% > ${policy.maxDiskUsedPercent}%`,
    };
  }
  if (snapshot.load1 > policy.maxLoad1) {
    return { ok: false, reason: `load1 ${snapshot.load1.toFixed(2)} > ${policy.maxLoad1}` };
  }
  if (snapshot.activeRenderPids.length >= policy.maxActiveRenderProcesses) {
    return {
      ok: false,
      reason: `render slots busy (${snapshot.activeRenderPids.length}/${policy.maxActiveRenderProcesses} processes)`,
    };
  }
  if (runningManagedHeavyTasks >= policy.maxRunningHeavyTasks) {
    return { ok: false, reason: `managed render-heavy slot is occupied (${runningManagedHeavyTasks})` };
  }
  if (
    task.kind === "exclusive-batch" &&
    policy.blockExclusiveWhileAnyExclusiveRuns &&
    snapshot.activeExclusiveBatchPids.length > 0
  ) {
    return { ok: false, reason: `exclusive CLI batch already active (${snapshot.activeExclusiveBatchPids.join(", ")})` };
  }
  return { ok: true };
}

export async function collectVpsResourceSnapshot(): Promise<VpsResourceSnapshot> {
  const [load1 = 0, load5 = 0, load15 = 0] = os.loadavg();
  const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => "");
  const memAvailableKb = Number(meminfo.match(/^MemAvailable:\s+(\d+)/m)?.[1] ?? 0);
  const memTotalKb = Number(meminfo.match(/^MemTotal:\s+(\d+)/m)?.[1] ?? 0);
  const diskOutput = await execFileAsync("df", ["-Pk", process.env.GENERATED_DIR?.trim() || "/"], { maxBuffer: 256 * 1024 })
    .then((result) => result.stdout)
    .catch(() => "");
  const diskFields = diskOutput.trim().split("\n").at(-1)?.split(/\s+/) ?? [];
  const diskTotalKb = Number(diskFields[1] ?? 0);
  const diskAvailableKb = Number(diskFields[3] ?? 0);
  const diskUsedPercent = Number(String(diskFields[4] ?? "0").replace("%", ""));
  const ps = await execFileAsync("ps", ["-eo", "pid=,args="], { maxBuffer: 2 * 1024 * 1024 })
    .then((result) => result.stdout)
    .catch(() => "");
  const activeRenderPids: number[] = [];
  const activeRemotionPids: number[] = [];
  const activeExclusiveBatchPids: number[] = [];
  for (const line of ps.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const args = match[2] ?? "";
    if (
      /remotion-cli\.js render|pnpm exec remotion render|@remotion\/compositor|chrome-headless-shell|ffmpeg .*react-motion-render/i
        .test(args)
    ) {
      activeRemotionPids.push(pid);
    }
    if (
      /remotion-cli\.js render|pnpm exec remotion render|@remotion\/compositor|chrome-headless-shell/i.test(args) ||
      (/ffmpeg\b/i.test(args) && /\/data\/parkourforge\/runtime\/video-worker\/jobs|react-motion-render|cli-render-batch/i.test(args))
    ) {
      activeRenderPids.push(pid);
    }
    if (/scripts\/cli-render-batch\.ts/.test(args) && !/\/usr\/local\/bin\/pnpm|\/pnpm /.test(args)) {
      activeExclusiveBatchPids.push(pid);
    }
  }
  return {
    checkedAt: nowIso(),
    load1,
    load5,
    load15,
    cpuCount: os.cpus().length,
    memAvailableGb: memAvailableKb > 0 ? memAvailableKb / 1024 / 1024 : os.freemem() / 1024 / 1024 / 1024,
    memTotalGb: memTotalKb > 0 ? memTotalKb / 1024 / 1024 : os.totalmem() / 1024 / 1024 / 1024,
    diskAvailableGb: diskAvailableKb > 0 ? diskAvailableKb / 1024 / 1024 : 0,
    diskTotalGb: diskTotalKb > 0 ? diskTotalKb / 1024 / 1024 : 0,
    diskUsedPercent: Number.isFinite(diskUsedPercent) ? diskUsedPercent : 0,
    activeRenderPids,
    activeRemotionPids,
    activeExclusiveBatchPids,
  };
}

function unitNameForTask(taskId: string): string {
  return `parkourforge-scheduled-${taskId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 56)}`;
}

async function systemctlShow(unitName: string): Promise<Record<string, string>> {
  const output = await execFileAsync("systemctl", [
    "show",
    unitName,
    "-p",
    "LoadState",
    "-p",
    "ActiveState",
    "-p",
    "SubState",
    "-p",
    "Result",
    "-p",
    "ExecMainStatus",
    "--no-pager",
  ]).then((result) => result.stdout).catch(() => "");
  return Object.fromEntries(
    output.split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf("=");
        return index === -1 ? [line, ""] : [line.slice(0, index), line.slice(index + 1)];
      }),
  );
}

async function refreshRunningTasks(state: VpsSchedulerState): Promise<VpsSchedulerState> {
  let next = state;
  for (const task of state.tasks) {
    if (task.status !== "running" || !task.unitName) continue;
    const unit = await systemctlShow(task.unitName);
    if (unit.ActiveState === "active" || unit.ActiveState === "activating") continue;
    const success = unit.Result === "success" || unit.ExecMainStatus === "0";
    task.status = success ? "completed" : "failed";
    task.finishedAt = nowIso();
    task.updatedAt = task.finishedAt;
    task.lastError = success ? undefined : `systemd result=${unit.Result || "unknown"} status=${unit.ExecMainStatus || "unknown"}`;
    next = addEvent(next, {
      level: success ? "info" : "error",
      taskId: task.id,
      message: success ? `Task completed: ${task.label}` : `Task failed: ${task.label} (${task.lastError})`,
    });
  }
  return next;
}

async function startTask(task: VpsScheduledTask): Promise<void> {
  const unitName = task.unitName || unitNameForTask(task.id);
  await execFileAsync("systemd-run", [
    "--unit",
    unitName,
    "--description",
    task.label,
    "--working-directory",
    task.cwd,
    "--property",
    "OOMScoreAdjust=500",
    "--property",
    "Nice=5",
    "--property",
    "Restart=no",
    "/bin/bash",
    "-lc",
    task.command,
  ], { maxBuffer: 1024 * 1024 });
  task.unitName = unitName;
  task.status = "running";
  task.attempts += 1;
  task.startedAt = nowIso();
  task.updatedAt = task.startedAt;
}

export async function enqueueVpsSchedulerTask(
  input: Omit<VpsScheduledTask, "id" | "status" | "attempts" | "createdAt" | "updatedAt"> & {
    id?: string;
  },
): Promise<{ task: VpsScheduledTask; created: boolean }> {
  return withVpsSchedulerLock(async () => {
    const state = await readVpsSchedulerState();
    const existing = input.uniqueKey
      ? state.tasks.find((task) =>
        task.uniqueKey === input.uniqueKey && (task.status === "queued" || task.status === "running"))
      : undefined;
    if (existing) {
      return { task: existing, created: false };
    }
    const timestamp = nowIso();
    const task: VpsScheduledTask = {
      id: input.id ?? makeId(input.kind),
      label: input.label,
      kind: input.kind,
      resourceClass: input.resourceClass,
      priority: input.priority,
      command: input.command,
      cwd: input.cwd,
      uniqueKey: input.uniqueKey,
      unitName: input.unitName,
      maxAttempts: input.maxAttempts,
      runAfter: input.runAfter,
      status: "queued",
      attempts: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await writeVpsSchedulerState(addEvent({ ...state, tasks: [task, ...state.tasks] }, {
      level: "info",
      taskId: task.id,
      message: `Queued task: ${task.label}`,
    }));
    return { task, created: true };
  });
}

export async function tickVpsRenderScheduler(
  policy: VpsSchedulerPolicy = DEFAULT_VPS_SCHEDULER_POLICY,
): Promise<{ state: VpsSchedulerState; snapshot: VpsResourceSnapshot; startedTask?: VpsScheduledTask; decision?: string }> {
  return withVpsSchedulerLock(async () => {
    let state = await refreshRunningTasks(await readVpsSchedulerState());
    const snapshot = await collectVpsResourceSnapshot();
    const runningManagedHeavyTasks = state.tasks.filter((task) =>
      task.status === "running" && task.resourceClass === "render-heavy"
    ).length;
    const queued = state.tasks
      .filter((task) => task.status === "queued")
      .filter((task) => !task.runAfter || Date.parse(task.runAfter) <= Date.now())
      .sort((left, right) => right.priority - left.priority || left.createdAt.localeCompare(right.createdAt));
    for (const task of queued) {
      const gate = evaluateVpsSchedulerGate(snapshot, policy, task, runningManagedHeavyTasks);
      if (!gate.ok) {
        state = addEvent(state, {
          level: "info",
          taskId: task.id,
          message: `Holding task: ${task.label} (${gate.reason})`,
        });
        await writeVpsSchedulerState(state);
        return { state, snapshot, decision: gate.reason };
      }
      try {
        await startTask(task);
        state = addEvent(state, {
          level: "info",
          taskId: task.id,
          message: `Started task: ${task.label} as ${task.unitName}`,
        });
        await writeVpsSchedulerState(state);
        return { state, snapshot, startedTask: task };
      } catch (error) {
        task.status = task.attempts + 1 >= task.maxAttempts ? "failed" : "queued";
        task.attempts += 1;
        task.updatedAt = nowIso();
        task.lastError = error instanceof Error ? error.message : String(error);
        state = addEvent(state, {
          level: "error",
          taskId: task.id,
          message: `Failed to start task: ${task.label} (${task.lastError})`,
        });
        await writeVpsSchedulerState(state);
        return { state, snapshot, decision: task.lastError };
      }
    }
    state = addEvent(state, {
      level: "info",
      message: "No queued task ready to start.",
    });
    await writeVpsSchedulerState(state);
    return { state, snapshot, decision: "no queued task" };
  });
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
