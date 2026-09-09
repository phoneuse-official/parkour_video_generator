#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defaultClientBatchParams, isExclusiveBatchClientId } from "@/lib/dapitalClientBatch";
import {
  collectVpsResourceSnapshot,
  enqueueVpsSchedulerTask,
  readVpsSchedulerState,
  shellQuote,
  tickVpsRenderScheduler,
  vpsSchedulerStatePath,
} from "@/lib/vpsRenderScheduler";
import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { reconcileDailyRemixAutomation } from "@/lib/dailyRemixAutomation";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "..", "..");
const cliArgs = process.argv.slice(2).filter((arg, index) => !(index === 0 && arg === "--"));

function argValue(name: string): string | undefined {
  return cliArgs
    .slice(1)
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.split("=")
    .slice(1)
    .join("=");
}

function hasFlag(name: string): boolean {
  return cliArgs.slice(1).includes(`--${name}`);
}

function numberArg(name: string, fallback: number): number {
  const value = Number(argValue(name));
  return Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function usage(): string {
  return [
    "Usage:",
    "  vps-render-scheduler status",
    "  vps-render-scheduler tick",
    "  vps-render-scheduler enqueue-exclusive --company=cluely --start=1 --limit=60",
    "  vps-render-scheduler enqueue-command --id=job-id --label='Label' --command='pnpm ...'",
    "  vps-render-scheduler task --id=job-id --action=pause|resume|cancel|reprioritize [--priority=50]",
    "",
    "The scheduler stores state in GENERATED_DIR/history/vps-render-scheduler.json.",
  ].join("\n");
}

function exclusiveCommand(options: {
  company: string;
  xlsx: string;
  start: number;
  limit: number;
  baseUrl: string;
  concurrency: number;
  repairRounds: number;
  fanout: number;
  noGate: boolean;
}): string {
  const args = [
    "pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx scripts/cli-render-batch.ts",
    `--company=${shellQuote(options.company)}`,
    `--xlsx=${shellQuote(options.xlsx)}`,
    `--start=${options.start}`,
    `--limit=${options.limit}`,
    `--base-url=${shellQuote(options.baseUrl)}`,
    `--concurrency=${options.concurrency}`,
    `--fanout=${options.fanout}`,
  ];
  if (options.noGate) {
    args.push("--no-gate");
  } else {
    args.push("--auto-repair-gate", `--repair-rounds=${options.repairRounds}`);
  }
  args.push("--execute");
  return args.join(" ");
}

async function enqueueExclusive(): Promise<void> {
  const company = argValue("company") ?? "cluely";
  if (!isExclusiveBatchClientId(company)) {
    throw new Error(`Unsupported exclusive client: ${company}`);
  }
  const defaults = defaultClientBatchParams(company);
  const start = numberArg("start", defaults.start);
  const limit = numberArg("limit", defaults.limit);
  const xlsx = argValue("xlsx") ?? defaults.xlsxPath;
  if (!xlsx) {
    throw new Error(`Missing --xlsx and no ${company.toUpperCase()}_SCRIPT_XLSX default is configured.`);
  }
  const command = exclusiveCommand({
    company,
    xlsx,
    start,
    limit,
    baseUrl: argValue("base-url") ?? defaults.baseUrl,
    concurrency: Math.max(1, numberArg("concurrency", 1)),
    repairRounds: Math.max(1, Math.min(2, numberArg("repair-rounds", 2))),
    fanout: Math.max(1, numberArg("fanout", 1)),
    noGate: hasFlag("no-gate"),
  });
  const uniqueKey = `exclusive:${company}:${path.resolve(xlsx)}:${start}:${limit}:${argValue("fanout") ?? "1"}`;
  const { task, created } = await enqueueVpsSchedulerTask({
    id: argValue("id"),
    label: argValue("label") ?? `${company} exclusive batch ${start}-${start + limit - 1}`,
    kind: "exclusive-batch",
    resourceClass: "render-heavy",
    resourceUnits: 8,
    priority: company === "dapital" ? 90 : 80,
    command,
    cwd: WEB_ROOT,
    uniqueKey,
    maxAttempts: Math.max(1, numberArg("max-attempts", 1)),
  });
  console.log(`${created ? "queued" : "already queued"} ${task.id}: ${task.label}`);
  console.log(task.command);
}

async function enqueueCommand(): Promise<void> {
  const command = argValue("command");
  if (!command) {
    throw new Error("--command is required.");
  }
  const id = argValue("id");
  const label = argValue("label") ?? id ?? "Scheduled command";
  const kind = (argValue("kind") ?? "generic") as "exclusive-batch" | "remix" | "growth" | "generic";
  const requestedResourceClass = (argValue("resource") ?? "render-heavy") as "render-heavy" | "light";
  const resourceClass = kind === "exclusive-batch" ? "render-heavy" : requestedResourceClass;
  const { task, created } = await enqueueVpsSchedulerTask({
    id,
    label,
    kind,
    resourceClass,
    resourceUnits: kind === "exclusive-batch"
      ? 8
      : resourceClass === "light" ? 0 : Math.max(1, numberArg("resource-units", 4)),
    priority: numberArg("priority", 10),
    command,
    cwd: argValue("cwd") ?? REPO_ROOT,
    uniqueKey: argValue("unique-key"),
    maxAttempts: Math.max(1, numberArg("max-attempts", 1)),
  });
  console.log(`${created ? "queued" : "already queued"} ${task.id}: ${task.label}`);
}

async function status(): Promise<void> {
  const [state, snapshot] = await Promise.all([
    readVpsSchedulerState(),
    collectVpsResourceSnapshot(),
  ]);
  console.log(`state: ${vpsSchedulerStatePath()}`);
  console.log(`load: ${snapshot.load1.toFixed(2)} ${snapshot.load5.toFixed(2)} ${snapshot.load15.toFixed(2)}`);
  console.log(`mem: ${snapshot.memAvailableGb.toFixed(1)}GB available / ${snapshot.memTotalGb.toFixed(1)}GB total`);
  console.log(`disk: ${snapshot.diskAvailableGb.toFixed(1)}GB available / ${snapshot.diskTotalGb.toFixed(1)}GB total (${snapshot.diskUsedPercent}% used)`);
  console.log(`render pids: ${snapshot.activeRenderPids.join(", ") || "-"}`);
  console.log(`remotion pids: ${snapshot.activeRemotionPids.join(", ") || "-"}`);
  console.log(`exclusive pids: ${snapshot.activeExclusiveBatchPids.join(", ") || "-"}`);
  console.log("");
  for (const task of state.tasks.slice().sort((left, right) => right.createdAt.localeCompare(left.createdAt)).slice(0, 20)) {
    console.log(`${task.status.padEnd(9)} p${String(task.priority).padEnd(3)} ${task.id} ${task.label}`);
    if (task.unitName) console.log(`           unit=${task.unitName}`);
    if (task.lastError) console.log(`           error=${task.lastError}`);
  }
}

async function tick(): Promise<void> {
  try {
    const daily = await reconcileDailyRemixAutomation();
    if (
      daily.created.length > 0
      || daily.hardAdBlocked.length > 0
      || daily.sourceBlocked > 0
      || daily.fanoutReconciled.length > 0
      || daily.fanoutReconcileFailed.length > 0
      || daily.sourceRefreshStarted === true
      || Boolean(daily.sourceRefreshError)
      || Boolean(daily.goalTelemetryError)
    ) {
      console.log(`daily-remix: ${JSON.stringify(daily)}`);
    }
  } catch (error) {
    // Daily source intake must never take down the render scheduler. Its state
    // file preserves the error for operators and the next bounded tick retries.
    console.error(`daily-remix held: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = await tickVpsRenderScheduler();
  if (result.startedTasks.length > 0) {
    for (const task of result.startedTasks) {
      console.log(`started ${task.id}: ${task.label}`);
    }
    return;
  }
  console.log(`held: ${result.decision}`);
}

async function updateTask(): Promise<void> {
  const { updateVpsSchedulerTask } = await import("@/lib/vpsRenderScheduler");
  const taskId = argValue("id");
  const action = argValue("action");
  if (!taskId || !action || !["pause", "resume", "cancel", "reprioritize"].includes(action)) {
    throw new Error("--id and --action=pause|resume|cancel|reprioritize are required.");
  }
  const task = await updateVpsSchedulerTask({
    taskId,
    action: action as "pause" | "resume" | "cancel" | "reprioritize",
    priority: action === "reprioritize" ? numberArg("priority", 0) : undefined,
  });
  console.log(`${task.status} ${task.id}: ${task.label}`);
}

async function main(): Promise<number> {
  await loadEnvFiles(WEB_ROOT);
  const command = cliArgs[0] ?? "status";
  if (command === "status") {
    await status();
    return 0;
  }
  if (command === "tick") {
    await tick();
    return 0;
  }
  if (command === "enqueue-exclusive") {
    await enqueueExclusive();
    return 0;
  }
  if (command === "enqueue-command") {
    await enqueueCommand();
    return 0;
  }
  if (command === "task") {
    await updateTask();
    return 0;
  }
  console.error(usage());
  return 2;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
