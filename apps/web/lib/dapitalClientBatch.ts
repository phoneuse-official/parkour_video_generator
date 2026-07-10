import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { isPlaybookCompany } from "@/lib/brandPlaybook";
import { GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import { enqueueVpsSchedulerTask, readVpsSchedulerState } from "@/lib/vpsRenderScheduler";

/** Widened to string: any playbook company gets an exclusive batch lane.
 * Legacy literals remain for the two hand-configured clients. */
export type ExclusiveBatchClientId = string;

export type DapitalBatchParams = {
  clientId: ExclusiveBatchClientId;
  start: number;
  limit: number;
  renderConcurrency: number;
  xlsxPath: string;
  coverImagePath: string;
  outputDir: string;
  baseUrl: string;
};

export type DapitalBatchRun = {
  runId: string;
  createdAt: string;
  status: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  schedulerTaskId?: string;
  pid?: number;
  params: DapitalBatchParams;
  paths: {
    runDir: string;
    logPath: string;
    exitCodePath: string;
    completedAtPath: string;
  };
  logTail: string;
  exitCode?: number;
  completedAt?: string;
  outputs: Array<{
    number: number;
    videoPath?: string;
    coverPath?: string;
    sizeBytes?: number;
  }>;
};

const execFileAsync = promisify(execFile);

type ExpectedBatchOutput = {
  number: number;
  exactPrefix?: string;
};

// Machine-neutral fallbacks (2026-07-06 audit): the old Mac-path defaults
// leaked onto the VPS — a phantom "/Volumes/Mac SSD/..." tree was silently
// created on the Linux root disk and renders landed outside /data.
const defaultRendersDir = () => GENERATED_RENDERS_DIR;
const openingFrameAsset = (file: string) => path.join(process.cwd(), "public", "assets", "opening-frame", file);

const CLIENT_DEFAULTS: Record<string, {
  xlsxPath: string;
  coverImagePath: string;
  outputDir: string;
}> = {
  dapital: {
    xlsxPath: process.env.DAPITAL_SCRIPT_XLSX ??
      path.join(process.cwd(), ".local", "dapital-scripts-v2.json"),
    coverImagePath: process.env.DAPITAL_COVER_IMAGE ??
      openingFrameAsset("dapital-peter-stewie-bull.png"),
    outputDir: process.env.DAPITAL_RENDER_DIR ?? defaultRendersDir(),
  },
  cluely: {
    xlsxPath: process.env.CLUELY_SCRIPT_XLSX ??
      path.join(process.cwd(), ".local", "cluely-scripts-v2.json"),
    coverImagePath: process.env.CLUELY_COVER_IMAGE ??
      openingFrameAsset("cluely-peter-stewie-blue.png"),
    outputDir: process.env.CLUELY_RENDER_DIR ?? defaultRendersDir(),
  },
};

const DEFAULT_BASE_URL = process.env.EXCLUSIVE_BATCH_BASE_URL ?? "http://127.0.0.1:3000";

export function isExclusiveBatchClientId(value: string): value is ExclusiveBatchClientId {
  if (value === "dapital" || value === "cluely") {
    return true;
  }
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(value)) {
    return false; // Path-segment safety: ids feed directory names.
  }
  return isPlaybookCompany(value);
}

/** Env-driven defaults for playbook companies without a hand-written entry:
 * <ID>_SCRIPT_XLSX / <ID>_COVER_IMAGE / <ID>_RENDER_DIR. */
function envDefaultsFor(clientId: string): { xlsxPath: string; coverImagePath: string; outputDir: string } {
  const prefix = clientId.toUpperCase().replace(/-/g, "_");
  return {
    xlsxPath: process.env[`${prefix}_SCRIPT_XLSX`] ?? "",
    coverImagePath: process.env[`${prefix}_COVER_IMAGE`] ?? "",
    outputDir: process.env[`${prefix}_RENDER_DIR`] ?? defaultRendersDir(),
  };
}

export function defaultClientBatchParams(clientId: ExclusiveBatchClientId): DapitalBatchParams {
  const defaults = CLIENT_DEFAULTS[clientId] ?? envDefaultsFor(clientId);
  return {
    clientId,
    start: 1,
    limit: 60,
    renderConcurrency: 1,
    xlsxPath: defaults.xlsxPath,
    coverImagePath: defaults.coverImagePath,
    outputDir: defaults.outputDir,
    baseUrl: DEFAULT_BASE_URL,
  };
}

export function defaultDapitalBatchParams(): DapitalBatchParams {
  return defaultClientBatchParams("dapital");
}

function repoRoot(): string {
  const cwd = process.cwd();
  return cwd.endsWith(path.join("apps", "web")) ? path.resolve(cwd, "..", "..") : cwd;
}

function batchRoot(clientId: ExclusiveBatchClientId): string {
  return path.join(repoRoot(), ".local", "exclusive-client-batches", clientId);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function intInRange(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(number)));
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value.trim() : fallback;
}

export function normalizeClientBatchParams(
  clientId: ExclusiveBatchClientId,
  input: unknown,
): DapitalBatchParams {
  const defaults = defaultClientBatchParams(clientId);
  const body = typeof input === "object" && input !== null ? input as Record<string, unknown> : {};
  const start = intInRange(body.start, defaults.start, 1, 60);
  return {
    clientId,
    start,
    limit: Math.min(intInRange(body.limit, defaults.limit, 1, 60), 61 - start),
    renderConcurrency: intInRange(body.renderConcurrency, defaults.renderConcurrency, 1, 4),
    xlsxPath: stringValue(body.xlsxPath, defaults.xlsxPath) || defaults.xlsxPath,
    coverImagePath: stringValue(body.coverImagePath, defaults.coverImagePath),
    outputDir: stringValue(body.outputDir, defaults.outputDir) || defaults.outputDir,
    baseUrl: stringValue(body.baseUrl, defaults.baseUrl) || defaults.baseUrl,
  };
}

export function normalizeDapitalBatchParams(input: unknown): DapitalBatchParams {
  return normalizeClientBatchParams("dapital", input);
}

async function readTail(filePath: string, maxBytes = 24000): Promise<string> {
  try {
    const file = await readFile(filePath);
    return file.subarray(Math.max(0, file.length - maxBytes)).toString("utf8");
  } catch {
    return "";
  }
}

async function readExitCode(filePath: string): Promise<number | undefined> {
  try {
    const value = (await readFile(filePath, "utf8")).trim();
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  } catch {
    return undefined;
  }
}

async function readCompletedAt(filePath: string): Promise<string | undefined> {
  try {
    return (await readFile(filePath, "utf8")).trim() || undefined;
  } catch {
    return undefined;
  }
}

async function scriptNumbersForParams(params: DapitalBatchParams): Promise<number[]> {
  return (await expectedOutputsForParams(params)).map((output) => output.number);
}

function slugifyAngle(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44)
    .replace(/-+$/, "");
  return slug || fallback;
}

function buildVariantId(number: number, angle: string): string {
  return `xlsx-${String(number).padStart(3, "0")}-${slugifyAngle(angle, `script-${number}`)}`;
}

async function expectedOutputsForParams(params: DapitalBatchParams): Promise<ExpectedBatchOutput[]> {
  if (params.xlsxPath.toLowerCase().endsWith(".json")) {
    try {
      const parsed = JSON.parse(await readFile(params.xlsxPath, "utf8")) as {
        scripts?: Array<{ number?: unknown; angle?: unknown; script?: unknown }>;
      } | Array<{ number?: unknown; angle?: unknown; script?: unknown }>;
      const rows = Array.isArray(parsed) ? parsed : parsed.scripts ?? [];
      const outputs = rows
        .filter((row) => typeof row?.script === "string" && row.script.trim())
        .map((row, index) => {
          const number = typeof row.number === "number" ? row.number : Number(row.number);
          const normalizedNumber = Number.isFinite(number) ? Math.trunc(number) : index + 1;
          return {
            number: normalizedNumber,
            exactPrefix: `${params.clientId}-${buildVariantId(normalizedNumber, String(row.angle ?? ""))}`,
          };
        })
        .filter((output) => output.number >= params.start)
        .slice(0, params.limit);
      if (outputs.length > 0) {
        return outputs;
      }
    } catch {
      // Fall through to the CLI range when the workbook cannot be read.
    }
  }
  return Array.from({ length: params.limit }, (_, index) => ({ number: params.start + index }));
}

async function findOutputs(params: DapitalBatchParams): Promise<DapitalBatchRun["outputs"]> {
  const outputs: DapitalBatchRun["outputs"] = [];
  const entries = await readdir(params.outputDir).catch(() => []);
  for (const expected of await expectedOutputsForParams(params)) {
    const numberPrefix = `${params.clientId}-xlsx-${String(expected.number).padStart(3, "0")}-`;
    const idPrefix = expected.exactPrefix ?? numberPrefix;
    const videoName = entries.find((entry) => entry.startsWith(idPrefix) && entry.endsWith(".mp4"));
    const coverName = entries.find((entry) => entry.startsWith(idPrefix) && /-cover\.(?:png|jpg|jpeg)$/i.test(entry));
    const videoPath = videoName ? path.join(params.outputDir, videoName) : undefined;
    const videoStats = videoPath ? await stat(videoPath).catch(() => null) : null;
    outputs.push({
      number: expected.number,
      videoPath,
      coverPath: coverName ? path.join(params.outputDir, coverName) : undefined,
      sizeBytes: videoStats?.size,
    });
  }
  return outputs;
}

async function resolveReadableOutputDir(params: DapitalBatchParams): Promise<string> {
  if (await readdir(params.outputDir).then(() => true).catch(() => false)) {
    return params.outputDir;
  }
  const fallback = defaultClientBatchParams(params.clientId).outputDir;
  return fallback || params.outputDir;
}

async function readRunJson(runDir: string): Promise<Omit<DapitalBatchRun, "status" | "logTail" | "outputs">> {
  const raw = await readFile(path.join(runDir, "run.json"), "utf8");
  return JSON.parse(raw) as Omit<DapitalBatchRun, "status" | "logTail" | "outputs">;
}

export async function readClientBatchRun(
  clientId: ExclusiveBatchClientId,
  runId: string,
): Promise<DapitalBatchRun> {
  if (runId.startsWith(`${clientId}-cli-`)) {
    const cliRun = (await listActiveCliClientBatchRuns(clientId)).find((run) => run.runId === runId);
    if (cliRun) {
      return cliRun;
    }
  }
  const runDir = path.join(batchRoot(clientId), runId);
  const run = await readRunJson(runDir);
  const paths = {
    runDir,
    logPath: existsSync(run.paths.logPath) ? run.paths.logPath : path.join(runDir, "batch.log"),
    exitCodePath: existsSync(run.paths.exitCodePath) ? run.paths.exitCodePath : path.join(runDir, "exit-code.txt"),
    completedAtPath: existsSync(run.paths.completedAtPath) ? run.paths.completedAtPath : path.join(runDir, "completed-at.txt"),
  };
  const params = {
    ...run.params,
    outputDir: await resolveReadableOutputDir(run.params),
  };
  const exitCode = await readExitCode(paths.exitCodePath);
  const completedAt = await readCompletedAt(paths.completedAtPath);
  const schedulerTask = run.schedulerTaskId
    ? (await readVpsSchedulerState()).tasks.find((task) => task.id === run.schedulerTaskId)
    : undefined;
  const status = exitCode === undefined
    ? schedulerTask?.status === "queued" || schedulerTask?.status === "paused" || schedulerTask?.status === "cancelled" || schedulerTask?.status === "failed"
      ? schedulerTask.status
      : "running"
    : exitCode === 0 ? "completed" : "failed";
  return {
    ...run,
    params,
    paths,
    status,
    exitCode,
    completedAt,
    logTail: await readTail(paths.logPath),
    outputs: await findOutputs(params),
  };
}

export async function readDapitalBatchRun(runId: string): Promise<DapitalBatchRun> {
  return readClientBatchRun("dapital", runId);
}

function cliFlag(args: string, name: string): string | undefined {
  const equals = args.match(new RegExp(`(?:^|\\s)--${name}=([^\\s]+)`));
  if (equals?.[1]) {
    return equals[1];
  }
  const spaced = args.match(new RegExp(`(?:^|\\s)--${name}\\s+([^\\s]+)`));
  return spaced?.[1];
}

function cliFlagNumber(args: string, name: string, fallback: number): number {
  const value = Number(cliFlag(args, name));
  return Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function decodeCliPath(value: string | undefined): string {
  return value ? value.replace(/\\ /g, " ") : "";
}

async function listActiveCliClientBatchRuns(clientId: ExclusiveBatchClientId): Promise<DapitalBatchRun[]> {
  if (process.env.VERCEL) {
    return [];
  }
  const output = await execFileAsync("ps", ["-eo", "pid=,etimes=,args="], { maxBuffer: 1024 * 1024 })
    .then((result) => result.stdout)
    .catch(() => "");
  const defaults = defaultClientBatchParams(clientId);
  const now = Date.now();
  const runs: DapitalBatchRun[] = [];
  for (const line of output.split("\n")) {
    if (!line.includes("scripts/cli-render-batch.ts")) continue;
    if (line.includes("/usr/local/bin/pnpm") || line.includes("/pnpm ")) continue;
    const company = cliFlag(line, "company");
    if (company !== clientId) continue;
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const args = match[3] ?? line;
    if (/\bbash\s+-lc\b|\b\/bin\/bash\b/.test(args)) continue;
    const pid = Number(match[1]);
    const elapsedSec = Number(match[2]);
    const start = cliFlagNumber(args, "start", defaults.start);
    const limit = cliFlagNumber(args, "limit", defaults.limit);
    const params: DapitalBatchParams = {
      ...defaults,
      clientId,
      start,
      limit,
      renderConcurrency: cliFlagNumber(args, "concurrency", defaults.renderConcurrency),
      xlsxPath: decodeCliPath(cliFlag(args, "xlsx")) || defaults.xlsxPath,
      baseUrl: decodeCliPath(cliFlag(args, "base-url")) || defaults.baseUrl,
      outputDir: await resolveReadableOutputDir(defaults),
    };
    const createdAt = new Date(now - (Number.isFinite(elapsedSec) ? elapsedSec * 1000 : 0)).toISOString();
    const outputNumbers = await scriptNumbersForParams(params);
    const firstOutput = outputNumbers[0] ?? start;
    const lastOutput = outputNumbers.at(-1) ?? (start + limit - 1);
    runs.push({
      runId: `${clientId}-cli-${pid}`,
      createdAt,
      status: "running",
      pid,
      params,
      paths: {
        runDir: "",
        logPath: "",
        exitCodePath: "",
        completedAtPath: "",
      },
      logTail: `CLI production batch is running: scripts ${firstOutput}-${lastOutput}.`,
      outputs: await findOutputs(params),
    });
  }
  return runs;
}

export async function listClientBatchRuns(clientId: ExclusiveBatchClientId): Promise<DapitalBatchRun[]> {
  const root = batchRoot(clientId);
  const entries = await readdir(root).catch(() => []);
  const pattern = new RegExp(`^${clientId}-\\d{8}T\\d{6}-[a-z0-9]+$`);
  const storedRuns = await Promise.all(
    entries
      .filter((entry) => pattern.test(entry))
      .map((entry) => readClientBatchRun(clientId, entry).catch(() => null)),
  );
  const cliRuns = await listActiveCliClientBatchRuns(clientId);
  return [...cliRuns, ...storedRuns]
    .filter((run): run is DapitalBatchRun => run !== null)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export async function listDapitalBatchRuns(): Promise<DapitalBatchRun[]> {
  return listClientBatchRuns("dapital");
}

export async function startClientBatchRun(params: DapitalBatchParams): Promise<DapitalBatchRun> {
  const root = repoRoot();
  const scriptPath = path.join(root, "scripts", "dapital_batch_from_xlsx.py");
  if (!existsSync(scriptPath)) {
    throw new Error(`Exclusive batch script not found: ${scriptPath}`);
  }
  if (!existsSync(params.xlsxPath)) {
    throw new Error(`${params.clientId} script workbook not found: ${params.xlsxPath}`);
  }
  if (params.coverImagePath && !existsSync(params.coverImagePath)) {
    throw new Error(`${params.clientId} cover image not found: ${params.coverImagePath}`);
  }

  const createdAt = new Date().toISOString();
  const runId = `${params.clientId}-${createdAt.replace(/[-:]/g, "").slice(0, 15)}-${Math.random().toString(36).slice(2, 8)}`;
  const runDir = path.join(batchRoot(params.clientId), runId);
  await mkdir(runDir, { recursive: true });
  await mkdir(params.outputDir, { recursive: true });
  const logPath = path.join(runDir, "batch.log");
  const exitCodePath = path.join(runDir, "exit-code.txt");
  const completedAtPath = path.join(runDir, "completed-at.txt");

  const args = [
    scriptPath,
    "--company-id", params.clientId,
    "--xlsx", params.xlsxPath,
    "--base-url", params.baseUrl,
    "--start", String(params.start),
    "--limit", String(params.limit),
    "--render-concurrency", String(params.renderConcurrency),
    "--scope", "production",
    "--render-dir", params.outputDir,
  ];
  if (params.coverImagePath) {
    args.push("--cover-image", params.coverImagePath);
  }
  const command = ["python3", ...args].map(shellQuote).join(" ");
  await writeFile(logPath, `[${createdAt}] Started ${runId}\n${command}\n\n`);

  const shellScript = [
    "set -o pipefail",
    `${command} >> ${shellQuote(logPath)} 2>&1`,
    "code=$?",
    `printf "%s" "$code" > ${shellQuote(exitCodePath)}`,
    `date -u +"%Y-%m-%dT%H:%M:%SZ" > ${shellQuote(completedAtPath)}`,
    "exit \"$code\"",
  ].join("\n");

  const schedulerTaskId = `exclusive-${runId}`;
  const run: DapitalBatchRun = {
    runId,
    createdAt,
    status: "queued",
    schedulerTaskId,
    params,
    paths: {
      runDir,
      logPath,
      exitCodePath,
      completedAtPath,
    },
    logTail: "",
    outputs: [],
  };
  await writeFile(path.join(runDir, "run.json"), JSON.stringify(run, null, 2));
  await enqueueVpsSchedulerTask({
    id: schedulerTaskId,
    label: `${params.clientId} exclusive batch ${params.start}-${params.start + params.limit - 1}`,
    kind: "exclusive-batch",
    resourceClass: "render-heavy",
    resourceUnits: 4,
    priority: 70,
    command: shellScript,
    cwd: root,
    uniqueKey: `exclusive:${params.clientId}:${runId}`,
    maxAttempts: 1,
  });
  return readClientBatchRun(params.clientId, runId);
}

export async function startDapitalBatchRun(params: DapitalBatchParams): Promise<DapitalBatchRun> {
  return startClientBatchRun({ ...params, clientId: "dapital" });
}
