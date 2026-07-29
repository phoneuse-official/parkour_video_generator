import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type VpsScheduledTaskStatus = "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
export type VpsScheduledTaskKind = "exclusive-batch" | "remix" | "growth" | "generic";
export type VpsScheduledTaskResourceClass = "render-heavy" | "light";

export type VpsScheduledTask = {
  id: string;
  label: string;
  kind: VpsScheduledTaskKind;
  resourceClass: VpsScheduledTaskResourceClass;
  resourceUnits: number;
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
  maxRunningResourceUnits?: number;
  maxStartsPerTick?: number;
  blockExclusiveWhileAnyExclusiveRuns: boolean;
};

export type VpsSchedulerDecision =
  | { ok: true }
  | { ok: false; reason: string };

export const DEFAULT_VPS_SCHEDULER_POLICY: VpsSchedulerPolicy = {
  minAvailableMemGb: Number(process.env.VPS_SCHEDULER_MIN_AVAILABLE_GB ?? 8),
  minAvailableDiskGb: Number(process.env.VPS_SCHEDULER_MIN_AVAILABLE_DISK_GB ?? 30),
  maxDiskUsedPercent: Number(process.env.VPS_SCHEDULER_MAX_DISK_USED_PERCENT ?? 82),
  maxLoad1: Number(process.env.VPS_SCHEDULER_MAX_LOAD1 ?? Math.max(8, os.cpus().length * 1.4)),
  maxActiveRenderProcesses: Number(process.env.VPS_SCHEDULER_MAX_ACTIVE_RENDER_PROCESSES ?? 12),
  maxRunningHeavyTasks: Number(process.env.VPS_SCHEDULER_MAX_HEAVY_TASKS ?? 2),
  maxRunningResourceUnits: Number(process.env.VPS_SCHEDULER_MAX_RESOURCE_UNITS ?? 8),
  maxStartsPerTick: Number(process.env.VPS_SCHEDULER_MAX_STARTS_PER_TICK ?? 2),
  blockExclusiveWhileAnyExclusiveRuns: process.env.VPS_SCHEDULER_BLOCK_EXCLUSIVE_BATCHES !== "0",
};

const MAX_EVENTS = 200;
const LOCK_STALE_MS = 2 * 60 * 1000;
const LOCK_HEARTBEAT_MS = 30_000;
const LOCK_MIN_HEARTBEAT_MS = 25;
const LOCK_GUARD_RELEASE_RETRIES = 20;

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeVpsSchedulerTaskEnvelope(input: Pick<
  VpsScheduledTask,
  "kind" | "resourceClass" | "priority" | "label" | "command"
> & {
  id?: string;
  uniqueKey?: string;
  resourceUnits?: number;
}): Pick<VpsScheduledTask, "resourceClass" | "resourceUnits" | "priority"> {
  const finitePriority = Math.max(
    -100,
    Math.min(100, Math.trunc(Number.isFinite(input.priority) ? input.priority : 0)),
  );
  if (input.kind === "exclusive-batch") {
    const identity = [input.id, input.uniqueKey, input.label, input.command]
      .filter(Boolean)
      .join(" ");
    const priority = /\bdapital\b/i.test(identity)
      ? 90
      : /\bcluely\b/i.test(identity)
        ? 80
        : finitePriority;
    return {
      resourceClass: "render-heavy",
      resourceUnits: 8,
      priority,
    };
  }
  if (input.resourceClass === "light") {
    return { resourceClass: "light", resourceUnits: 0, priority: finitePriority };
  }
  const requestedUnits = Number.isFinite(input.resourceUnits)
    ? Math.trunc(input.resourceUnits ?? 4)
    : 4;
  return {
    resourceClass: "render-heavy",
    resourceUnits: Math.max(1, Math.min(8, requestedUnits)),
    priority: finitePriority,
  };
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

function isFsError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function emptyState(): VpsSchedulerState {
  return { version: 1, updatedAt: nowIso(), tasks: [], events: [] };
}

const VPS_SCHEDULER_TASK_KEYS = new Set([
  "id",
  "label",
  "kind",
  "resourceClass",
  "resourceUnits",
  "priority",
  "command",
  "cwd",
  "status",
  "uniqueKey",
  "unitName",
  "attempts",
  "maxAttempts",
  "createdAt",
  "updatedAt",
  "runAfter",
  "startedAt",
  "finishedAt",
  "lastError",
]);
const VPS_SCHEDULER_EVENT_KEYS = new Set([
  "timestamp",
  "level",
  "message",
  "taskId",
]);
const VPS_SCHEDULER_STATUSES = new Set<VpsScheduledTaskStatus>([
  "queued",
  "running",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);
const VPS_SCHEDULER_KINDS = new Set<VpsScheduledTaskKind>([
  "exclusive-batch",
  "remix",
  "growth",
  "generic",
]);
const VPS_SCHEDULER_RESOURCE_CLASSES = new Set<VpsScheduledTaskResourceClass>([
  "render-heavy",
  "light",
]);
const VPS_SCHEDULER_EVENT_LEVELS = new Set<VpsSchedulerEvent["level"]>([
  "info",
  "warn",
  "error",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isBoundedString(
  value: unknown,
  options: { min?: number; max: number; trim?: boolean } = { max: 1 },
): value is string {
  if (typeof value !== "string") return false;
  const min = options.min ?? 1;
  return (
    value.length >= min &&
    value.length <= options.max &&
    !value.includes("\0") &&
    (options.trim === false || value.trim() === value)
  );
}

function isIsoTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  ) {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function schedulerTaskIdFragment(taskId: string, maxLength: number): string {
  return taskId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, maxLength);
}

function schedulerUnitNameBelongsToTask(
  unitName: string,
  taskId: string,
  attempt: number,
): boolean {
  const legacyName = `parkourforge-scheduled-${schedulerTaskIdFragment(taskId, 56)}`;
  if (unitName === legacyName) return true;
  const attemptPrefix = `parkourforge-scheduled-${schedulerTaskIdFragment(taskId, 44)}-a${attempt}-`;
  return (
    unitName.startsWith(attemptPrefix) &&
    /^[a-zA-Z0-9_-]{1,24}$/.test(unitName.slice(attemptPrefix.length))
  );
}

function invalidSchedulerState(statePath: string, reason: string): never {
  throw new Error(`VPS scheduler state at ${statePath} is malformed: ${reason}.`);
}

function assertExactKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  statePath: string,
  context: string,
): void {
  const unsupported = Object.keys(record).find((key) => !allowed.has(key));
  if (unsupported) {
    invalidSchedulerState(statePath, `${context} contains unsupported field ${unsupported}`);
  }
}

function parseVpsSchedulerTask(
  value: unknown,
  statePath: string,
  index: number,
): VpsScheduledTask {
  const context = `task ${index}`;
  if (!isRecord(value)) invalidSchedulerState(statePath, `${context} is not an object`);
  assertExactKeys(value, VPS_SCHEDULER_TASK_KEYS, statePath, context);

  const requiredKeys = [
    "id",
    "label",
    "kind",
    "resourceClass",
    "priority",
    "command",
    "cwd",
    "status",
    "attempts",
    "maxAttempts",
    "createdAt",
    "updatedAt",
  ];
  if (requiredKeys.some((key) => !Object.hasOwn(value, key))) {
    invalidSchedulerState(statePath, `${context} is missing a required field`);
  }
  if (!isBoundedString(value.id, { max: 128 })) {
    invalidSchedulerState(statePath, `${context} has an invalid id`);
  }
  if (!isBoundedString(value.label, { max: 512 })) {
    invalidSchedulerState(statePath, `${context} has an invalid label`);
  }
  if (typeof value.kind !== "string" || !VPS_SCHEDULER_KINDS.has(value.kind as VpsScheduledTaskKind)) {
    invalidSchedulerState(statePath, `${context} has an invalid kind`);
  }
  if (
    typeof value.resourceClass !== "string" ||
    !VPS_SCHEDULER_RESOURCE_CLASSES.has(value.resourceClass as VpsScheduledTaskResourceClass)
  ) {
    invalidSchedulerState(statePath, `${context} has an invalid resource class`);
  }
  // The first production scheduler schema predated resourceUnits. This field
  // is scheduling policy rather than attempt identity, so it is safe to derive
  // only when absent: light tasks consume zero, generic heavy tasks use the
  // historical four-unit default, and Exclusive tasks are normalized to the
  // full eight-unit single-VPS reservation below. A present malformed value is
  // still rejected, and no unit/status/timestamp identity is ever repaired.
  const resourceUnits = value.resourceUnits === undefined
    ? value.resourceClass === "light" ? 0 : 4
    : value.resourceUnits;
  if (
    !Number.isInteger(resourceUnits) ||
    (value.resourceClass === "light" && resourceUnits !== 0) ||
    (value.resourceClass === "render-heavy" && ((resourceUnits as number) < 1 || (resourceUnits as number) > 8))
  ) {
    invalidSchedulerState(statePath, `${context} has invalid resource units`);
  }
  if (!Number.isInteger(value.priority) || (value.priority as number) < -100 || (value.priority as number) > 100) {
    invalidSchedulerState(statePath, `${context} has an invalid priority`);
  }
  if (!isBoundedString(value.command, { max: 65_536, trim: false }) || !value.command.trim()) {
    invalidSchedulerState(statePath, `${context} has an invalid command`);
  }
  if (
    !isBoundedString(value.cwd, { max: 4_096 }) ||
    !path.isAbsolute(value.cwd)
  ) {
    invalidSchedulerState(statePath, `${context} has an invalid working directory`);
  }
  if (typeof value.status !== "string" || !VPS_SCHEDULER_STATUSES.has(value.status as VpsScheduledTaskStatus)) {
    invalidSchedulerState(statePath, `${context} has an invalid status`);
  }
  if (value.uniqueKey !== undefined && !isBoundedString(value.uniqueKey, { max: 2_048 })) {
    invalidSchedulerState(statePath, `${context} has an invalid unique key`);
  }
  if (value.unitName !== undefined && !isBoundedString(value.unitName, { max: 128 })) {
    invalidSchedulerState(statePath, `${context} has an invalid systemd unit name`);
  }
  if (!Number.isInteger(value.attempts) || (value.attempts as number) < 0 || (value.attempts as number) > 1_000_000) {
    invalidSchedulerState(statePath, `${context} has invalid attempts`);
  }
  if (!Number.isInteger(value.maxAttempts) || (value.maxAttempts as number) < 1 || (value.maxAttempts as number) > 1_000) {
    invalidSchedulerState(statePath, `${context} has invalid maxAttempts`);
  }
  if (!isIsoTimestamp(value.createdAt) || !isIsoTimestamp(value.updatedAt)) {
    invalidSchedulerState(statePath, `${context} has invalid required timestamps`);
  }
  for (const key of ["runAfter", "startedAt", "finishedAt"] as const) {
    if (value[key] !== undefined && !isIsoTimestamp(value[key])) {
      invalidSchedulerState(statePath, `${context} has an invalid ${key}`);
    }
  }
  if (value.lastError !== undefined && !isBoundedString(value.lastError, { max: 16_384, trim: false })) {
    invalidSchedulerState(statePath, `${context} has an invalid lastError`);
  }

  const attempts = value.attempts as number;
  const status = value.status as VpsScheduledTaskStatus;
  const hasUnit = value.unitName !== undefined;
  const hasStarted = value.startedAt !== undefined;
  const hasFinished = value.finishedAt !== undefined;
  if (hasUnit !== hasStarted) {
    invalidSchedulerState(statePath, `${context} has incomplete attempt identity`);
  }
  if (hasUnit && (
    attempts < 1 ||
    !schedulerUnitNameBelongsToTask(value.unitName as string, value.id as string, attempts)
  )) {
    invalidSchedulerState(statePath, `${context} has a unit name not owned by its current attempt`);
  }
  if (status === "queued" && (hasUnit || hasFinished)) {
    invalidSchedulerState(statePath, `${context} queued state retains an attempt identity`);
  }
  if (status === "running" && (!hasUnit || hasFinished || attempts < 1)) {
    invalidSchedulerState(statePath, `${context} running state has no exact live attempt identity`);
  }
  if ((status === "completed" || status === "failed") && (!hasUnit || !hasFinished || attempts < 1)) {
    invalidSchedulerState(statePath, `${context} terminal state has no exact finished attempt identity`);
  }
  if (status === "completed" && value.lastError !== undefined) {
    invalidSchedulerState(statePath, `${context} completed state retains an error`);
  }
  if (status === "failed" && !isBoundedString(value.lastError, { max: 16_384, trim: false })) {
    invalidSchedulerState(statePath, `${context} failed state has no error`);
  }
  if (status === "paused" && !hasUnit && hasFinished) {
    invalidSchedulerState(statePath, `${context} paused state has an orphaned finish time`);
  }
  if (status === "cancelled" && !hasFinished) {
    invalidSchedulerState(statePath, `${context} cancelled state has no finish time`);
  }
  if (Date.parse(value.updatedAt as string) < Date.parse(value.createdAt as string)) {
    invalidSchedulerState(statePath, `${context} was updated before it was created`);
  }
  if (
    hasStarted &&
    Date.parse(value.startedAt as string) < Date.parse(value.createdAt as string)
  ) {
    invalidSchedulerState(statePath, `${context} started before it was created`);
  }
  if (
    hasFinished &&
    hasStarted &&
    Date.parse(value.finishedAt as string) < Date.parse(value.startedAt as string)
  ) {
    invalidSchedulerState(statePath, `${context} finished before it started`);
  }
  if (
    hasFinished &&
    Date.parse(value.finishedAt as string) > Date.parse(value.updatedAt as string)
  ) {
    invalidSchedulerState(statePath, `${context} finish time is newer than its update time`);
  }
  return { ...value, resourceUnits } as unknown as VpsScheduledTask;
}

function parseVpsSchedulerEvent(
  value: unknown,
  statePath: string,
  index: number,
  taskIds: ReadonlySet<string>,
): VpsSchedulerEvent {
  const context = `event ${index}`;
  if (!isRecord(value)) invalidSchedulerState(statePath, `${context} is not an object`);
  assertExactKeys(value, VPS_SCHEDULER_EVENT_KEYS, statePath, context);
  if (!Object.hasOwn(value, "timestamp") || !Object.hasOwn(value, "level") || !Object.hasOwn(value, "message")) {
    invalidSchedulerState(statePath, `${context} is missing a required field`);
  }
  if (!isIsoTimestamp(value.timestamp)) {
    invalidSchedulerState(statePath, `${context} has an invalid timestamp`);
  }
  if (typeof value.level !== "string" || !VPS_SCHEDULER_EVENT_LEVELS.has(value.level as VpsSchedulerEvent["level"])) {
    invalidSchedulerState(statePath, `${context} has an invalid level`);
  }
  if (!isBoundedString(value.message, { max: 16_384, trim: false }) || !value.message.trim()) {
    invalidSchedulerState(statePath, `${context} has an invalid message`);
  }
  if (
    value.taskId !== undefined &&
    (!isBoundedString(value.taskId, { max: 128 }) || !taskIds.has(value.taskId))
  ) {
    invalidSchedulerState(statePath, `${context} references an unknown task`);
  }
  return value as unknown as VpsSchedulerEvent;
}

function parseVpsSchedulerState(value: unknown, statePath: string): VpsSchedulerState {
  if (!isRecord(value)) invalidSchedulerState(statePath, "root is not an object");
  const rootKeys = new Set(["version", "updatedAt", "tasks", "events"]);
  assertExactKeys(value, rootKeys, statePath, "root");
  if (value.version !== 1) invalidSchedulerState(statePath, "version is unsupported");
  if (!isIsoTimestamp(value.updatedAt)) invalidSchedulerState(statePath, "updatedAt is invalid");
  if (!Array.isArray(value.tasks) || value.tasks.length > 20_000) {
    invalidSchedulerState(statePath, "task collection is invalid or too large");
  }
  if (!Array.isArray(value.events) || value.events.length > MAX_EVENTS) {
    invalidSchedulerState(statePath, "event collection is invalid or too large");
  }

  const tasks = value.tasks.map((task, index) => parseVpsSchedulerTask(task, statePath, index));
  const taskIds = new Set<string>();
  const unitNames = new Set<string>();
  const activeUniqueKeys = new Set<string>();
  for (const task of tasks) {
    if (taskIds.has(task.id)) invalidSchedulerState(statePath, `duplicate task id ${task.id}`);
    taskIds.add(task.id);
    if (task.unitName) {
      if (unitNames.has(task.unitName)) invalidSchedulerState(statePath, `duplicate unit name ${task.unitName}`);
      unitNames.add(task.unitName);
    }
    if (
      task.uniqueKey &&
      ["queued", "running", "paused"].includes(task.status)
    ) {
      if (activeUniqueKeys.has(task.uniqueKey)) {
        invalidSchedulerState(statePath, `duplicate active unique key ${task.uniqueKey}`);
      }
      activeUniqueKeys.add(task.uniqueKey);
    }
  }
  const events = value.events.map((event, index) =>
    parseVpsSchedulerEvent(event, statePath, index, taskIds));

  const normalizedTasks = tasks.map((task) => ({
    ...task,
    ...normalizeVpsSchedulerTaskEnvelope(task),
  }));
  return {
    version: 1,
    updatedAt: value.updatedAt,
    tasks: normalizedTasks,
    events,
  };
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
  const statePath = vpsSchedulerStatePath();
  let raw: string;
  try {
    const stateInfo = await lstat(statePath);
    if (!stateInfo.isFile() || stateInfo.isSymbolicLink()) {
      throw new Error("scheduler state is not a regular file");
    }
    if (stateInfo.size > 32 * 1024 * 1024) {
      throw new Error("scheduler state exceeds 32 MiB");
    }
    raw = await readFile(statePath, "utf8");
  } catch (error) {
    if (isFsError(error, "ENOENT")) return emptyState();
    throw new Error(`Could not read VPS scheduler state at ${statePath}.`, { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`VPS scheduler state at ${statePath} is invalid JSON.`, { cause: error });
  }
  return parseVpsSchedulerState(parsed, statePath);
}

export async function writeVpsSchedulerState(state: VpsSchedulerState): Promise<void> {
  const filePath = vpsSchedulerStatePath();
  const parentDir = path.dirname(filePath);
  await mkdir(parentDir, { recursive: true });
  const persistedState = parseVpsSchedulerState(
    { ...state, updatedAt: nowIso() },
    filePath,
  );
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let tempHandle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // Scheduler state includes the command/cwd needed to resume an attempt;
    // keep it private and make the pre-launch intent durable before systemd
    // can accept paid work.
    tempHandle = await open(tempPath, "wx", 0o600);
    await tempHandle.writeFile(
      JSON.stringify(persistedState, null, 2),
      "utf8",
    );
    await tempHandle.sync();
    await tempHandle.close();
    tempHandle = undefined;
    await rename(tempPath, filePath);
    const parentHandle = await open(parentDir, "r");
    try {
      await parentHandle.sync();
    } finally {
      await parentHandle.close();
    }
  } catch (error) {
    await tempHandle?.close().catch(() => undefined);
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

type SchedulerLockOwner = {
  version: 1;
  token: string;
  pid: number;
  hostname: string;
  createdAt: string;
  bootId?: string;
  processStartTicks?: string;
};

type SchedulerLockSnapshot = {
  device: number;
  inode: number;
  ownerDevice: number;
  ownerInode: number;
  heartbeatDevice: number;
  heartbeatInode: number;
  heartbeatAtMs: number;
  owner: SchedulerLockOwner;
};

function parseProcStartTicks(raw: string, expectedPid: number): string {
  const firstSpace = raw.indexOf(" ");
  const commandEnd = raw.lastIndexOf(")");
  const pid = Number(raw.slice(0, firstSpace));
  const suffix = commandEnd >= 0 ? raw.slice(commandEnd + 1).trim().split(/\s+/) : [];
  const startTicks = suffix[19];
  if (pid !== expectedPid || !startTicks || !/^\d+$/.test(startTicks)) {
    throw new Error(`Could not validate Linux process identity for pid ${expectedPid}.`);
  }
  return startTicks;
}

async function linuxBootId(): Promise<string> {
  const value = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
  if (!/^[a-f0-9-]{16,64}$/i.test(value)) {
    throw new Error("Linux boot id is missing or malformed.");
  }
  return value;
}

async function linuxProcessStartTicks(pid: number): Promise<string> {
  return parseProcStartTicks(await readFile(`/proc/${pid}/stat`, "utf8"), pid);
}

async function currentSchedulerLockOwner(token: string): Promise<SchedulerLockOwner> {
  const owner: SchedulerLockOwner = {
    version: 1,
    token,
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: nowIso(),
  };
  if (process.platform === "linux") {
    owner.bootId = await linuxBootId();
    owner.processStartTicks = await linuxProcessStartTicks(process.pid);
  }
  return owner;
}

function parseSchedulerLockOwner(raw: string): SchedulerLockOwner {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error("VPS render scheduler lock owner receipt is not valid JSON.", { cause: error });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("VPS render scheduler lock owner receipt is not an object.");
  }
  const record = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "version",
    "token",
    "pid",
    "hostname",
    "createdAt",
    "bootId",
    "processStartTicks",
  ]);
  if (Object.keys(record).some((key) => !allowedKeys.has(key))) {
    throw new Error("VPS render scheduler lock owner receipt contains unsupported fields.");
  }
  if (
    record.version !== 1 ||
    typeof record.token !== "string" ||
    !/^[a-f0-9-]{36}$/i.test(record.token) ||
    !Number.isInteger(record.pid) ||
    (record.pid as number) < 1 ||
    typeof record.hostname !== "string" ||
    !record.hostname.trim() ||
    typeof record.createdAt !== "string" ||
    !Number.isFinite(Date.parse(record.createdAt)) ||
    (record.bootId !== undefined && (
      typeof record.bootId !== "string" || !/^[a-f0-9-]{16,64}$/i.test(record.bootId)
    )) ||
    (record.processStartTicks !== undefined && (
      typeof record.processStartTicks !== "string" || !/^\d+$/.test(record.processStartTicks)
    )) ||
    (record.bootId === undefined) !== (record.processStartTicks === undefined)
  ) {
    throw new Error("VPS render scheduler lock owner receipt is malformed.");
  }
  return record as SchedulerLockOwner;
}

async function schedulerLockSnapshot(lockDir: string): Promise<SchedulerLockSnapshot> {
  const ownerPath = path.join(lockDir, "owner");
  const heartbeatPath = path.join(lockDir, "heartbeat");
  const [lockInfo, ownerInfo, heartbeatInfo, ownerRaw, heartbeatRaw] = await Promise.all([
    lstat(lockDir),
    lstat(ownerPath),
    lstat(heartbeatPath),
    readFile(ownerPath, "utf8"),
    readFile(heartbeatPath, "utf8"),
  ]);
  if (!lockInfo.isDirectory() || lockInfo.isSymbolicLink()) {
    throw new Error("VPS render scheduler lock is not a real directory.");
  }
  if (!ownerInfo.isFile() || ownerInfo.isSymbolicLink()) {
    throw new Error("VPS render scheduler lock owner receipt is not a regular file.");
  }
  if (!heartbeatInfo.isFile() || heartbeatInfo.isSymbolicLink()) {
    throw new Error("VPS render scheduler lock heartbeat is not a regular file.");
  }
  const owner = parseSchedulerLockOwner(ownerRaw);
  if (heartbeatRaw !== `${owner.token}\n`) {
    throw new Error("VPS render scheduler lock heartbeat token does not match its owner receipt.");
  }
  return {
    device: lockInfo.dev,
    inode: lockInfo.ino,
    ownerDevice: ownerInfo.dev,
    ownerInode: ownerInfo.ino,
    heartbeatDevice: heartbeatInfo.dev,
    heartbeatInode: heartbeatInfo.ino,
    heartbeatAtMs: heartbeatInfo.mtimeMs,
    owner,
  };
}

async function exactSchedulerLockOwnerIsActive(owner: SchedulerLockOwner): Promise<boolean> {
  if (owner.hostname !== os.hostname()) {
    throw new Error("VPS render scheduler lock belongs to another host; stale takeover is unsafe.");
  }
  if (process.platform === "linux") {
    if (!owner.bootId || !owner.processStartTicks) {
      throw new Error("VPS render scheduler lock has no exact Linux process identity.");
    }
    const currentBootId = await linuxBootId();
    if (currentBootId !== owner.bootId) return false;
    try {
      return await linuxProcessStartTicks(owner.pid) === owner.processStartTicks;
    } catch (error) {
      if (isFsError(error, "ENOENT")) return false;
      throw new Error("Could not verify the VPS render scheduler lock owner's process identity.", {
        cause: error,
      });
    }
  }

  // There is no portable process-start identity on non-Linux hosts. A reused
  // live PID therefore causes a safe false-live lock; only ESRCH proves death.
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    if (isFsError(error, "ESRCH")) return false;
    if (isFsError(error, "EPERM")) return true;
    throw new Error("Could not verify the VPS render scheduler lock owner's process.", {
      cause: error,
    });
  }
}

/** Serialize lock creation, stale takeover and release. This arbitration
 * guard is deliberately never stolen: a crash in the very short mutation
 * window fails closed instead of permitting two scheduler owners. */
async function acquireSchedulerLockGuard(
  lockDir: string,
  retries = 0,
): Promise<(() => Promise<void>) | null> {
  const guardDir = `${lockDir}.guard`;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await mkdir(guardDir);
      const owned = await stat(guardDir);
      return async () => {
        const current = await stat(guardDir).catch(() => undefined);
        if (current?.dev === owned.dev && current.ino === owned.ino) {
          await rm(guardDir, { recursive: true, force: true });
        }
      };
    } catch (error) {
      if (!isFsError(error, "EEXIST")) throw error;
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return null;
}

type SchedulerLockOptions = {
  /** Test/diagnostic override. Production retains the two-minute floor. */
  staleMs?: number;
  /** Test/diagnostic override. Production defaults to a 30-second heartbeat. */
  heartbeatMs?: number;
};

async function acquireSchedulerLock(
  options: SchedulerLockOptions = {},
): Promise<() => Promise<void>> {
  const lockDir = schedulerLockDir();
  const ownerToken = randomUUID();
  const owner = await currentSchedulerLockOwner(ownerToken);
  const ownerReceipt = JSON.stringify(owner);
  const staleMs = Math.max(LOCK_STALE_MS, options.staleMs ?? LOCK_STALE_MS);
  const maxHeartbeatMs = Math.max(LOCK_MIN_HEARTBEAT_MS, Math.floor(staleMs / 3));
  const heartbeatMs = Math.max(
    LOCK_MIN_HEARTBEAT_MS,
    Math.min(maxHeartbeatMs, options.heartbeatMs ?? Math.min(LOCK_HEARTBEAT_MS, maxHeartbeatMs)),
  );
  // A fresh runtime may enqueue before any state writer has created the
  // generated history directory. Lock acquisition must not depend on an
  // unrelated batch-selection path having created that parent first.
  await mkdir(path.dirname(lockDir), { recursive: true });

  const releaseGuard = await acquireSchedulerLockGuard(lockDir);
  if (!releaseGuard) {
    throw new Error("VPS render scheduler lock mutation is already in progress.");
  }

  let heartbeatHandle: Awaited<ReturnType<typeof open>> | undefined;
  let ownedSnapshot: SchedulerLockSnapshot | undefined;
  const createOwnedLock = async (): Promise<boolean> => {
    try {
      await mkdir(lockDir);
    } catch (error) {
      if (isFsError(error, "EEXIST")) return false;
      throw error;
    }
    let heartbeat: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await writeFile(path.join(lockDir, "owner"), ownerReceipt, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      heartbeat = await open(path.join(lockDir, "heartbeat"), "wx+", 0o600);
      await heartbeat.writeFile(`${ownerToken}\n`, "utf8");
      await heartbeat.sync();
      heartbeatHandle = heartbeat;
      ownedSnapshot = await schedulerLockSnapshot(lockDir);
      return true;
    } catch (error) {
      await heartbeat?.close().catch(() => undefined);
      await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  };

  let acquired = false;
  try {
    acquired = await createOwnedLock();
    if (!acquired) {
      const before = await schedulerLockSnapshot(lockDir).catch((error: unknown) => {
        if (isFsError(error, "ENOENT")) return null;
        throw error;
      });
      if (!before) {
        acquired = await createOwnedLock();
      } else if (Date.now() - before.heartbeatAtMs < staleMs) {
        throw new Error("VPS render scheduler is already running.");
      } else if (await exactSchedulerLockOwnerIsActive(before.owner)) {
        // Heartbeat age alone is never authority to steal. A blocked event loop
        // or slow systemd call can exceed staleMs while the exact owner lives.
        throw new Error("VPS render scheduler is already running.");
      } else {
        const staleLockDir = `${lockDir}.stale-${ownerToken}`;
        try {
          await rename(lockDir, staleLockDir);
        } catch (error) {
          if (!isFsError(error, "ENOENT")) throw error;
          acquired = await createOwnedLock();
        }
        if (!acquired) {
          const moved = await schedulerLockSnapshot(staleLockDir);
          if (
            moved.device !== before.device ||
            moved.inode !== before.inode ||
            moved.ownerDevice !== before.ownerDevice ||
            moved.ownerInode !== before.ownerInode ||
            moved.heartbeatDevice !== before.heartbeatDevice ||
            moved.heartbeatInode !== before.heartbeatInode
          ) {
            await rename(staleLockDir, lockDir).catch(() => undefined);
            throw new Error("VPS render scheduler lock changed during stale takeover.");
          }
          try {
            acquired = await createOwnedLock();
          } catch (error) {
            await rename(staleLockDir, lockDir).catch(() => undefined);
            throw error;
          }
          await rm(staleLockDir, { recursive: true, force: true });
        }
      }
    }
  } finally {
    await releaseGuard();
  }

  if (!acquired || !heartbeatHandle || !ownedSnapshot) {
    await heartbeatHandle?.close().catch(() => undefined);
    throw new Error("VPS render scheduler is already running.");
  }

  let heartbeatChain = Promise.resolve();
  let heartbeatFailed = false;
  const heartbeatTimer = setInterval(() => {
    heartbeatChain = heartbeatChain.then(async () => {
      const now = new Date();
      await heartbeatHandle!.utimes(now, now);
    }).catch((error) => {
      if (!heartbeatFailed) {
        heartbeatFailed = true;
        console.error(
          "[vpsRenderScheduler] lock heartbeat failed; stale takeover remains fail-closed:",
          error instanceof Error ? error.message : String(error),
        );
      }
    });
  }, heartbeatMs);
  heartbeatTimer.unref?.();

  let released = false;
  return async () => {
    if (released) return;
    released = true;
    clearInterval(heartbeatTimer);
    await heartbeatChain;
    const releaseOperationGuard = await acquireSchedulerLockGuard(
      lockDir,
      LOCK_GUARD_RELEASE_RETRIES,
    );
    if (!releaseOperationGuard) {
      await heartbeatHandle?.close().catch(() => undefined);
      return;
    }
    try {
      const current = await schedulerLockSnapshot(lockDir).catch((error: unknown) => {
        if (isFsError(error, "ENOENT")) return null;
        throw error;
      });
      if (
        current &&
        current.device === ownedSnapshot!.device &&
        current.inode === ownedSnapshot!.inode &&
        current.ownerDevice === ownedSnapshot!.ownerDevice &&
        current.ownerInode === ownedSnapshot!.ownerInode &&
        current.heartbeatDevice === ownedSnapshot!.heartbeatDevice &&
        current.heartbeatInode === ownedSnapshot!.heartbeatInode &&
        current.owner.token === ownerToken
      ) {
        await heartbeatHandle?.close();
        heartbeatHandle = undefined;
        await rm(lockDir, { recursive: true, force: true });
      }
    } finally {
      await heartbeatHandle?.close().catch(() => undefined);
      heartbeatHandle = undefined;
      await releaseOperationGuard();
    }
  };
}

export async function withVpsSchedulerLock<T>(
  fn: () => Promise<T>,
  options: SchedulerLockOptions = {},
): Promise<T> {
  const release = await acquireSchedulerLock(options);
  try {
    return await fn();
  } finally {
    await release();
  }
}

export function evaluateVpsSchedulerGate(
  snapshot: VpsResourceSnapshot,
  policy: VpsSchedulerPolicy,
  task: Pick<VpsScheduledTask, "kind" | "resourceClass"> & { resourceUnits?: number },
  runningManagedHeavyTasks: number,
  runningManagedResourceUnits = runningManagedHeavyTasks,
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
  const maxResourceUnits = policy.maxRunningResourceUnits ?? policy.maxRunningHeavyTasks;
  const requestedResourceUnits = Math.max(1, task.resourceUnits ?? 1);
  if (runningManagedResourceUnits + requestedResourceUnits > maxResourceUnits) {
    return {
      ok: false,
      reason: `managed resource budget is full (${runningManagedResourceUnits}+${requestedResourceUnits}/${maxResourceUnits})`,
    };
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

export type VpsResourceSnapshotDependencies = {
  runCommand?: (
    command: string,
    args: string[],
    options: { maxBuffer: number },
  ) => Promise<{ stdout: string }>;
};

export async function collectVpsResourceSnapshot(
  dependencies: VpsResourceSnapshotDependencies = {},
): Promise<VpsResourceSnapshot> {
  const runCommand = dependencies.runCommand ?? execFileAsync;
  const [load1 = 0, load5 = 0, load15 = 0] = os.loadavg();
  const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => "");
  const memAvailableKb = Number(meminfo.match(/^MemAvailable:\s+(\d+)/m)?.[1] ?? 0);
  const memTotalKb = Number(meminfo.match(/^MemTotal:\s+(\d+)/m)?.[1] ?? 0);
  const diskOutput = await runCommand("df", ["-Pk", process.env.GENERATED_DIR?.trim() || "/"], { maxBuffer: 256 * 1024 })
    .then((result) => result.stdout)
    .catch(() => "");
  const diskFields = diskOutput.trim().split("\n").at(-1)?.split(/\s+/) ?? [];
  const diskTotalKb = Number(diskFields[1] ?? 0);
  const diskAvailableKb = Number(diskFields[3] ?? 0);
  const diskUsedPercent = Number(String(diskFields[4] ?? "0").replace("%", ""));
  // Process discovery is a paid-work safety input, not optional telemetry.
  // If it is unavailable, interpreting the result as zero active renders can
  // overlap a manual Exclusive/supply process with a new managed launch.
  const ps = await runCommand("ps", ["-eo", "pid=,args="], { maxBuffer: 2 * 1024 * 1024 })
    .then((result) => result.stdout);
  const activeRenderPids: number[] = [];
  const activeRemotionPids: number[] = [];
  const activeExclusiveBatchPids: number[] = [];
  let parsedProcessRows = 0;
  for (const line of ps.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    if (!match) continue;
    parsedProcessRows += 1;
    const pid = Number(match[1]);
    const args = match[2] ?? "";
    const isStoredExclusiveRunner = /lib\/dapitalClientBatch\.ts.*--run-(?:supply|batch)=/.test(args);
    // Exclusive queue per-job render child (CODEX_EXCLUSIVE_WORKERS lane).
    // Additive next to the legacy batch patterns until the batch path is
    // deleted (rollout step 8). The resident claimer (exclusive-worker.ts)
    // deliberately does NOT match: it is a permanent daemon, and counting it
    // would hold the scheduler admission gate and deploy idle proof busy
    // forever.
    const isExclusiveQueueJobRunner =
      /scripts\/render-one-exclusive\.ts/.test(args) &&
      !/\/usr\/local\/bin\/pnpm|\/pnpm /.test(args);
    if (
      /remotion-cli\.js render|pnpm exec remotion render|@remotion\/compositor|chrome-headless-shell|ffmpeg .*react-motion-render/i
        .test(args)
    ) {
      activeRemotionPids.push(pid);
    }
    if (
      /remotion-cli\.js render|pnpm exec remotion render|@remotion\/compositor|chrome-headless-shell/i.test(args) ||
      (/ffmpeg\b/i.test(args) && /\/data\/parkourforge\/runtime\/video-worker\/jobs|react-motion-render|cli-render-batch/i.test(args)) ||
      isStoredExclusiveRunner ||
      isExclusiveQueueJobRunner
    ) {
      activeRenderPids.push(pid);
    }
    if (
      isStoredExclusiveRunner ||
      isExclusiveQueueJobRunner ||
      (/scripts\/cli-render-batch\.ts/.test(args) && !/\/usr\/local\/bin\/pnpm|\/pnpm /.test(args))
    ) {
      activeExclusiveBatchPids.push(pid);
    }
  }
  if (parsedProcessRows === 0) {
    throw new Error("ps process discovery returned no parseable process rows.");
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

export function vpsSchedulerUnitNameForTask(
  taskId: string,
  attempt: number,
  nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
): string {
  const safeTaskId = schedulerTaskIdFragment(taskId, 44);
  const safeNonce = nonce.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 24);
  return `parkourforge-scheduled-${safeTaskId}-a${Math.max(1, Math.trunc(attempt))}-${safeNonce}`;
}

export type VpsSchedulerCompletionReceipt = {
  version: 1;
  unitName: string;
  attempt: number;
  exitCode: number;
  finishedAt: string;
};

export type VpsSchedulerCompletionReceiptRead =
  | { state: "missing" }
  | { state: "valid"; receipt: VpsSchedulerCompletionReceipt }
  | { state: "invalid"; reason: string };

function assertSchedulerGeneratedUnitName(unitName: string): void {
  if (!/^parkourforge-scheduled-[a-zA-Z0-9_-]+$/.test(unitName)) {
    throw new Error("Invalid scheduler-generated systemd unit name.");
  }
}

export function vpsSchedulerCompletionReceiptPath(unitName: string): string {
  assertSchedulerGeneratedUnitName(unitName);
  return path.join(`${vpsSchedulerStatePath()}.receipts`, `${unitName}.json`);
}

export function parseVpsSchedulerCompletionReceipt(
  raw: string | undefined,
  expected: { unitName: string; attempt: number },
): VpsSchedulerCompletionReceiptRead {
  if (raw === undefined) return { state: "missing" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { state: "invalid", reason: "receipt is not valid JSON" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { state: "invalid", reason: "receipt is not an object" };
  }
  const record = value as Record<string, unknown>;
  const expectedKeys = ["attempt", "exitCode", "finishedAt", "unitName", "version"];
  if (Object.keys(record).sort().join("\0") !== expectedKeys.join("\0")) {
    return { state: "invalid", reason: "receipt fields do not match the versioned schema" };
  }
  if (record.version !== 1) {
    return { state: "invalid", reason: "receipt version is unsupported" };
  }
  if (record.unitName !== expected.unitName) {
    return { state: "invalid", reason: "receipt unit does not match the running attempt" };
  }
  if (
    !Number.isInteger(record.attempt) ||
    record.attempt !== expected.attempt ||
    expected.attempt < 1
  ) {
    return { state: "invalid", reason: "receipt attempt does not match the running attempt" };
  }
  if (
    !Number.isInteger(record.exitCode) ||
    (record.exitCode as number) < 0 ||
    (record.exitCode as number) > 255
  ) {
    return { state: "invalid", reason: "receipt exit code is invalid" };
  }
  if (
    typeof record.finishedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.finishedAt) ||
    !Number.isFinite(Date.parse(record.finishedAt))
  ) {
    return { state: "invalid", reason: "receipt completion time is invalid" };
  }
  return {
    state: "valid",
    receipt: record as VpsSchedulerCompletionReceipt,
  };
}

export async function readVpsSchedulerCompletionReceipt(
  unitName: string,
  attempt: number,
): Promise<VpsSchedulerCompletionReceiptRead> {
  let raw: string | undefined;
  try {
    raw = await readFile(vpsSchedulerCompletionReceiptPath(unitName), "utf8");
  } catch (error) {
    if (isFsError(error, "ENOENT")) {
      return { state: "missing" };
    }
    return { state: "invalid", reason: "receipt could not be read" };
  }
  return parseVpsSchedulerCompletionReceipt(raw, { unitName, attempt });
}

export type VpsSystemdUnitDisposition =
  | { state: "running"; reason?: string }
  | { state: "completed" }
  | { state: "failed"; interrupted: boolean; reason: string };

export function classifyVpsSystemdUnit(
  unit: Readonly<Record<string, string>>,
): VpsSystemdUnitDisposition {
  if (
    unit.LoadState === "loaded" &&
    ["active", "activating", "deactivating", "reloading"].includes(unit.ActiveState)
  ) {
    return { state: "running" };
  }
  if (unit.LoadState !== "loaded") {
    return {
      state: "failed",
      interrupted: true,
      reason: `systemd unit interrupted/lost (load=${unit.LoadState || "unknown"})`,
    };
  }
  if (
    unit.ActiveState === "inactive" &&
    unit.Result === "success" &&
    unit.ExecMainStatus === "0"
  ) {
    return { state: "completed" };
  }
  return {
    state: "failed",
    interrupted: false,
    reason: `systemd result=${unit.Result || "unknown"} status=${unit.ExecMainStatus || "unknown"}`,
  };
}

export function classifyVpsSchedulerAttempt(
  unit: Readonly<Record<string, string>>,
  receipt: VpsSchedulerCompletionReceiptRead,
): VpsSystemdUnitDisposition {
  if (receipt.state === "invalid") {
    return {
      state: "running",
      reason: `attempt outcome uncertain: invalid completion receipt (${receipt.reason})`,
    };
  }
  if (receipt.state === "valid") {
    if (receipt.receipt.exitCode === 0) {
      return { state: "completed" };
    }
    return {
      state: "failed",
      interrupted: false,
      reason: `task command exited with status ${receipt.receipt.exitCode}`,
    };
  }
  return classifyVpsSystemdUnit(unit);
}

function vpsSchedulerAttemptWrapper(
  command: string,
  unitName: string,
  attempt: number,
): string {
  const receiptPath = vpsSchedulerCompletionReceiptPath(unitName);
  const receiptDir = path.dirname(receiptPath);
  const receiptTempPrefix = `${receiptPath}.tmp`;
  // The task command must run in its own shell. In particular, an `exit` in
  // that command may terminate the inner process, but must never skip the
  // attempt receipt written by this scheduler-owned outer process.
  return [
    "set +e",
    "umask 077",
    `mkdir -p -- ${shellQuote(receiptDir)} || exit 125`,
    `/bin/bash -lc ${shellQuote(command)}`,
    "receipt_exit_code=$?",
    'receipt_finished_at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"',
    `receipt_tmp=${shellQuote(receiptTempPrefix)}."$$"`,
    `printf '{"version":1,"unitName":"${unitName}","attempt":${attempt},"exitCode":%d,"finishedAt":"%s"}\\n' "$receipt_exit_code" "$receipt_finished_at" > "$receipt_tmp"`,
    "receipt_write_code=$?",
    '[ "$receipt_write_code" -eq 0 ] || exit 125',
    '/bin/sync -f "$receipt_tmp" || exit 125',
    `mv -f -- "$receipt_tmp" ${shellQuote(receiptPath)}`,
    "receipt_write_code=$?",
    '[ "$receipt_write_code" -eq 0 ] || exit 125',
    `/bin/sync -f ${shellQuote(receiptDir)} || exit 125`,
    'exit "$receipt_exit_code"',
  ].join("\n");
}

export function vpsSchedulerSystemdRunArgs(
  task: Pick<VpsScheduledTask, "label" | "cwd" | "command">,
  unitName: string,
  attempt: number,
): string[] {
  assertSchedulerGeneratedUnitName(unitName);
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error("Invalid scheduler attempt number.");
  }
  return [
    "--unit",
    unitName,
    "--collect",
    "--description",
    task.label,
    "--working-directory",
    task.cwd,
    "--property",
    "EnvironmentFile=/opt/parkourforge/.env.local",
    "--property",
    "EnvironmentFile=/opt/parkourforge-current/deploy/systemd/parkourforge-runtime.env",
    "--property",
    "OOMScoreAdjust=500",
    "--property",
    "Nice=5",
    "--property",
    "Restart=no",
    "/bin/bash",
    "-lc",
    vpsSchedulerAttemptWrapper(task.command, unitName, attempt),
  ];
}

function parseSystemctlShowOutput(output: string): Record<string, string> {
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

const SYSTEMCTL_SHOW_PROPERTIES = [
  "LoadState",
  "ActiveState",
  "SubState",
  "Result",
  "ExecMainStatus",
] as const;

function hasCompleteSystemctlShowState(unit: Readonly<Record<string, string>>): boolean {
  return (
    Boolean(unit.LoadState) &&
    Boolean(unit.ActiveState) &&
    SYSTEMCTL_SHOW_PROPERTIES.every((property) => Object.hasOwn(unit, property))
  );
}

function systemctlErrorStdout(error: unknown): string {
  if (!error || typeof error !== "object" || !("stdout" in error)) return "";
  const stdout = error.stdout;
  if (typeof stdout === "string") return stdout;
  return Buffer.isBuffer(stdout) ? stdout.toString("utf8") : "";
}

async function systemctlShow(unitName: string): Promise<Record<string, string>> {
  const args = ["show", unitName];
  for (const property of SYSTEMCTL_SHOW_PROPERTIES) {
    args.push("-p", property);
  }
  args.push("--no-pager");
  let output: string;
  try {
    output = (await execFileAsync("systemctl", args)).stdout;
  } catch (error) {
    // `systemctl show` exits non-zero for a collected/missing unit but can
    // still return a complete, authoritative state on stdout. A transport or
    // manager failure has no such state and must not be confused with a lost
    // unit: doing so could release a running task's scheduler reservation.
    output = systemctlErrorStdout(error);
    const unit = parseSystemctlShowOutput(output);
    if (hasCompleteSystemctlShowState(unit)) return unit;
    throw new Error(
      `Could not reconcile systemd unit ${unitName}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
  const unit = parseSystemctlShowOutput(output);
  if (!hasCompleteSystemctlShowState(unit)) {
    throw new Error(`Could not reconcile systemd unit ${unitName}: systemctl returned incomplete state.`);
  }
  return unit;
}

async function refreshRunningTasks(
  state: VpsSchedulerState,
  readSystemdUnit: (unitName: string) => Promise<Record<string, string>> = systemctlShow,
): Promise<VpsSchedulerState> {
  let next = state;
  for (const task of state.tasks) {
    if (task.status !== "running" || !task.unitName) continue;
    // A receipt is durable across both `systemd-run --collect` and a scheduler
    // restart, so it is the primary completion truth. Only a missing receipt
    // falls back to the transient unit while that unit still exists.
    const receipt = await readVpsSchedulerCompletionReceipt(task.unitName, task.attempts);
    const unit = receipt.state === "missing" ? await readSystemdUnit(task.unitName) : {};
    if (receipt.state === "missing" && !hasCompleteSystemctlShowState(unit)) {
      throw new Error(
        `Could not reconcile systemd unit ${task.unitName}: systemctl returned incomplete state.`,
      );
    }
    const disposition = classifyVpsSchedulerAttempt(unit, receipt);
    if (disposition.state === "running") {
      if (disposition.reason && task.lastError !== disposition.reason) {
        task.lastError = disposition.reason;
        task.updatedAt = nowIso();
        next = addEvent(next, {
          level: "error",
          taskId: task.id,
          message: `Task remains reserved pending reconciliation: ${task.label} (${disposition.reason})`,
        });
      }
      continue;
    }
    const success = disposition.state === "completed";
    task.status = success ? "completed" : "failed";
    task.finishedAt = nowIso();
    task.updatedAt = task.finishedAt;
    task.lastError = success ? undefined : disposition.reason;
    next = addEvent(next, {
      level: success ? "info" : "error",
      taskId: task.id,
      message: success ? `Task completed: ${task.label}` : `Task failed: ${task.label} (${task.lastError})`,
    });
  }
  return next;
}

function prepareTaskStart(task: VpsScheduledTask): void {
  const nextAttempt = task.attempts + 1;
  // A stopped or failed transient unit can remain known to systemd until it is
  // collected. Every launch gets an attempt-scoped, unique name so resume can
  // never collide with a previous unit.
  task.unitName = vpsSchedulerUnitNameForTask(task.id, nextAttempt);
  task.status = "running";
  task.attempts = nextAttempt;
  task.startedAt = nowIso();
  task.updatedAt = task.startedAt;
  task.finishedAt = undefined;
  task.lastError = undefined;
}

async function launchPreparedTask(task: VpsScheduledTask): Promise<void> {
  if (task.status !== "running" || !task.unitName || task.attempts < 1) {
    throw new Error("Scheduler task attempt was not prepared before launch.");
  }
  await execFileAsync(
    "systemd-run",
    vpsSchedulerSystemdRunArgs(task, task.unitName, task.attempts),
    { maxBuffer: 1024 * 1024 },
  );
}

export async function enqueueVpsSchedulerTask(
  input: Omit<VpsScheduledTask, "id" | "status" | "attempts" | "createdAt" | "updatedAt" | "resourceUnits" | "unitName"> & {
    id?: string;
    resourceUnits?: number;
  },
): Promise<{ task: VpsScheduledTask; created: boolean }> {
  return withVpsSchedulerLock(async () => {
    const state = await readVpsSchedulerState();
    const existing = input.uniqueKey
      ? state.tasks.find((task) =>
        task.uniqueKey === input.uniqueKey &&
        (task.status === "queued" || task.status === "running" || task.status === "paused"))
      : undefined;
    if (existing) {
      return { task: existing, created: false };
    }
    const timestamp = nowIso();
    const normalizedEnvelope = normalizeVpsSchedulerTaskEnvelope(input);
    const task: VpsScheduledTask = {
      id: input.id ?? makeId(input.kind),
      label: input.label,
      kind: input.kind,
      resourceClass: normalizedEnvelope.resourceClass,
      resourceUnits: normalizedEnvelope.resourceUnits,
      priority: normalizedEnvelope.priority,
      command: input.command,
      cwd: input.cwd,
      uniqueKey: input.uniqueKey,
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

export function planVpsSchedulerStarts(options: {
  tasks: VpsScheduledTask[];
  snapshot: VpsResourceSnapshot;
  policy: VpsSchedulerPolicy;
  now?: number;
}): { startTaskIds: string[]; holds: Array<{ taskId: string; reason: string }> } {
  let runningHeavy = options.tasks.filter((task) => task.status === "running" && task.resourceClass === "render-heavy").length;
  let runningUnits = options.tasks
    .filter((task) => task.status === "running" && task.resourceClass === "render-heavy")
    .reduce((sum, task) => sum + Math.max(1, task.resourceUnits ?? 1), 0);
  // Exclusive supply tasks later exec the renderer inside the same managed
  // unit. This was a hard mutex; the operator raised it (2026-07-19) so two
  // 30-video runs can render in parallel on the idle 8-core VPS. The
  // heavy-task and resource-unit gates below still bound total load.
  const maxExclusiveBatches = (() => {
    const parsed = Number(process.env.VPS_SCHEDULER_MAX_EXCLUSIVE_BATCHES ?? 2);
    return Number.isInteger(parsed) ? Math.max(1, Math.min(4, parsed)) : 2;
  })();
  let exclusiveRunningOrPlannedCount = options.tasks.filter((task) =>
    task.status === "running" && task.kind === "exclusive-batch"
  ).length;
  const maxStarts = Math.max(1, options.policy.maxStartsPerTick ?? 1);
  const startTaskIds: string[] = [];
  const holds: Array<{ taskId: string; reason: string }> = [];
  const now = options.now ?? Date.now();
  const queued = options.tasks
    .filter((task) => task.status === "queued")
    .filter((task) => !task.runAfter || Date.parse(task.runAfter) <= now)
    .sort((left, right) => right.priority - left.priority || left.createdAt.localeCompare(right.createdAt));
  for (const task of queued) {
    if (task.kind === "exclusive-batch" && exclusiveRunningOrPlannedCount >= maxExclusiveBatches) {
      holds.push({ taskId: task.id, reason: "another managed exclusive batch is running or already selected this tick" });
      continue;
    }
    const gate = evaluateVpsSchedulerGate(options.snapshot, options.policy, task, runningHeavy, runningUnits);
    if (!gate.ok) {
      holds.push({ taskId: task.id, reason: gate.reason });
      continue;
    }
    if (startTaskIds.length >= maxStarts) continue;
    startTaskIds.push(task.id);
    if (task.kind === "exclusive-batch") {
      exclusiveRunningOrPlannedCount += 1;
    }
    if (task.resourceClass === "render-heavy") {
      runningHeavy += 1;
      runningUnits += Math.max(1, task.resourceUnits ?? 1);
    }
  }
  return { startTaskIds, holds };
}

export type VpsSchedulerTickDependencies = {
  collectResourceSnapshot?: () => Promise<VpsResourceSnapshot>;
  launchTaskAttempt?: (task: VpsScheduledTask) => Promise<void>;
  readSystemdUnit?: (unitName: string) => Promise<Record<string, string>>;
};

export async function tickVpsRenderScheduler(
  policy: VpsSchedulerPolicy = DEFAULT_VPS_SCHEDULER_POLICY,
  dependencies: VpsSchedulerTickDependencies = {},
): Promise<{
  state: VpsSchedulerState;
  snapshot: VpsResourceSnapshot;
  startedTask?: VpsScheduledTask;
  startedTasks: VpsScheduledTask[];
  decisions: Array<{ taskId: string; reason: string }>;
  decision?: string;
}> {
  return withVpsSchedulerLock(async () => {
    let state = await refreshRunningTasks(
      await readVpsSchedulerState(),
      dependencies.readSystemdUnit,
    );
    const snapshot = await (
      dependencies.collectResourceSnapshot ?? collectVpsResourceSnapshot
    )();
    const launchTaskAttempt = dependencies.launchTaskAttempt ?? launchPreparedTask;
    const startedTasks: VpsScheduledTask[] = [];
    const decisions: Array<{ taskId: string; reason: string }> = [];
    const queued = state.tasks
      .filter((task) => task.status === "queued")
      .filter((task) => !task.runAfter || Date.parse(task.runAfter) <= Date.now())
      .sort((left, right) => right.priority - left.priority || left.createdAt.localeCompare(right.createdAt));
    const plan = planVpsSchedulerStarts({ tasks: state.tasks, snapshot, policy });
    const plannedStarts = new Set(plan.startTaskIds);
    const holdByTask = new Map(plan.holds.map((hold) => [hold.taskId, hold.reason]));
    for (const task of queued) {
      const holdReason = holdByTask.get(task.id);
      if (holdReason) {
        decisions.push({ taskId: task.id, reason: holdReason });
        const holdMarker = `held: ${holdReason}`;
        if (task.lastError !== holdMarker) {
          task.lastError = holdMarker;
          task.updatedAt = nowIso();
          state = addEvent(state, {
            level: "info",
            taskId: task.id,
            message: `Holding task: ${task.label} (${holdReason})`,
          });
        }
        continue;
      }
      if (!plannedStarts.has(task.id)) continue;
      const previousAttemptState = {
        status: task.status,
        attempts: task.attempts,
        unitName: task.unitName,
        startedAt: task.startedAt,
        finishedAt: task.finishedAt,
        lastError: task.lastError,
        updatedAt: task.updatedAt,
      };
      prepareTaskStart(task);
      state = addEvent(state, {
        level: "info",
        taskId: task.id,
        message: `Preparing task attempt: ${task.label} as ${task.unitName}`,
      });
      try {
        // Commit the exact attempt and receipt identity before crossing the
        // systemd boundary. If this scheduler dies after systemd accepts the
        // unit, the next process sees a running task and reconciles the unit or
        // its durable receipt instead of launching the queued command again.
        await writeVpsSchedulerState(state);
      } catch (error) {
        // No external launch was attempted, so restoring the queued state is
        // safe. The final state write below may recover a transient write
        // failure; a persistent storage failure still rejects the whole tick.
        Object.assign(task, previousAttemptState);
        task.lastError = `could not persist launch intent: ${
          error instanceof Error ? error.message : String(error)
        }`;
        task.updatedAt = nowIso();
        state = addEvent(state, {
          level: "error",
          taskId: task.id,
          message: `Did not launch task: ${task.label} (${task.lastError})`,
        });
        decisions.push({ taskId: task.id, reason: task.lastError });
        continue;
      }
      try {
        await launchTaskAttempt(task);
        task.lastError = undefined;
        state = addEvent(state, {
          level: "info",
          taskId: task.id,
          message: `Started task: ${task.label} as ${task.unitName}`,
        });
        startedTasks.push(task);
      } catch (error) {
        // `systemd-run` errors are not proof that the unit did not start: the
        // manager may have accepted it before the client connection failed.
        // Keep the precommitted task running. The next tick resolves it from
        // the receipt or systemd state, preventing an automatic duplicate of a
        // command that may already have incurred paid work.
        task.updatedAt = nowIso();
        task.lastError = `launch outcome uncertain: ${
          error instanceof Error ? error.message : String(error)
        }`;
        state = addEvent(state, {
          level: "error",
          taskId: task.id,
          message: `Task launch requires reconciliation: ${task.label} (${task.lastError})`,
        });
        decisions.push({ taskId: task.id, reason: task.lastError });
      }
    }
    if (startedTasks.length === 0 && queued.length === 0) {
      state = addEvent(state, {
        level: "info",
        message: "No queued task ready to start.",
      });
    }
    await writeVpsSchedulerState(state);
    const decision = startedTasks.length > 0
      ? undefined
      : decisions[0]?.reason ?? "no queued task";
    return {
      state,
      snapshot,
      startedTask: startedTasks[0],
      startedTasks,
      decisions,
      decision,
    };
  });
}

export type VpsSchedulerTaskAction = "pause" | "resume" | "cancel" | "reprioritize";

export async function updateVpsSchedulerTask(input: {
  taskId: string;
  action: VpsSchedulerTaskAction;
  priority?: number;
}): Promise<VpsScheduledTask> {
  return withVpsSchedulerLock(async () => {
    let state = await refreshRunningTasks(await readVpsSchedulerState());
    const task = state.tasks.find((candidate) => candidate.id === input.taskId);
    if (!task) {
      throw new Error(`Scheduler task not found: ${input.taskId}`);
    }

    if (input.action === "reprioritize") {
      if (!Number.isFinite(input.priority)) {
        throw new Error("A numeric priority is required.");
      }
      task.priority = Math.max(-100, Math.min(100, Math.trunc(input.priority ?? 0)));
    } else if (input.action === "pause") {
      if (task.status === "running" && task.unitName) {
        await execFileAsync("systemctl", ["stop", task.unitName], { maxBuffer: 256 * 1024 });
      }
      if (task.status !== "completed" && task.status !== "cancelled") {
        task.status = "paused";
      }
    } else if (input.action === "resume") {
      if (task.status === "paused" || task.status === "failed") {
        task.status = "queued";
        task.unitName = undefined;
        task.startedAt = undefined;
        task.finishedAt = undefined;
        task.lastError = undefined;
      }
    } else if (input.action === "cancel") {
      if (task.status === "running" && task.unitName) {
        // A failed stop is an uncertain paid/heavy process, not a cancelled
        // task. Propagate the error before mutating/persisting scheduler state
        // so its resource reservation remains held and the next tick cannot
        // overlap another render with a unit that may still be active.
        await execFileAsync("systemctl", ["stop", task.unitName], { maxBuffer: 256 * 1024 });
      }
      if (task.status !== "completed") {
        task.status = "cancelled";
        task.finishedAt = nowIso();
      }
    }

    task.updatedAt = nowIso();
    state = addEvent(state, {
      level: "info",
      taskId: task.id,
      message: `${input.action} task: ${task.label}`,
    });
    await writeVpsSchedulerState(state);
    return task;
  });
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
