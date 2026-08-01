import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { isDirectExecution } from "@/lib/_node/directExecution";
import { isPlaybookCompany } from "@/lib/brandPlaybook";
import {
  exclusiveVariantId,
  readExclusiveScriptWorkbook,
  type ExclusiveScriptRow,
} from "@/lib/exclusiveBatchWorkbook";
import {
  exclusiveScriptFingerprint,
  validateExclusiveBatchScript,
} from "@/lib/exclusiveBatchQuality";
import {
  exclusiveBatchResultPublishAuthority,
  exclusivePublishAuthority,
  type ExclusivePublishAuthority,
} from "@/lib/exclusiveReadyDelivery";
import {
  assessCurrentExclusiveProductionInventory,
  currentExclusiveScriptProvenanceIssues,
  exclusiveProductionInventoryRowIssues,
  type ExclusiveCurrentInventoryAssessmentOptions,
} from "@/lib/exclusiveProductionInventory";
import {
  assertExclusiveSupplyProviderRetrySafe,
  canonicalExclusiveSupplyFilePath,
  exclusiveSupplySha256,
  isCommittedExclusiveSupplyStatus,
  parseExclusiveSupplyTransactionReceipt,
  readExclusiveSupplyRegularFile,
  writeExclusiveSupplyTextAtomic,
} from "@/lib/exclusiveSupplyTransaction";
import { acquireExclusiveGenerationLock } from "@/lib/exclusiveGenerationLock";
import {
  exclusiveVisualContractDigest,
  isTopicAuthoredExclusiveContract,
} from "@/lib/exclusiveVisualContract";
import { GENERATED_HISTORY_DIR, GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import type { ExclusiveScriptGenerationProvenance } from "@/lib/exclusiveScriptProvenance";
import {
  authoritativeReadyArtifactVariantIds,
  listReadyRenderArtifactsForCompany,
  listReadyRenderArtifactVariantIds,
} from "@/lib/renderArtifactStore";
import { isSafeVariantId } from "@/lib/variant";
import {
  enqueueVpsSchedulerTask,
  readVpsSchedulerState,
  type VpsScheduledTask,
} from "@/lib/vpsRenderScheduler";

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

export type ExclusiveBatchItem = {
  number: number;
  angle: string;
  variantId: string;
  fingerprint: string;
  /** Pins the exact script-bound visual authority copied into selection.json. */
  qualityContractDigest?: string;
  qualityWarnings: string[];
  scriptProvenance?: ExclusiveScriptGenerationProvenance;
};

export type ExclusiveBatchInventory = {
  total: number;
  rendered: number;
  reserved: number;
  available: number;
  invalid: number;
};

export type ExclusiveBatchRunStage = "supplying-scripts" | "rendering";

export type ExclusiveBatchScriptSupply = {
  requestedCount: number;
  availableAtStart: number;
  shortage: number;
  chunkSize: number;
  completedCount: number;
  nextScriptNumber: number;
  stagingDir: string;
  completedAt?: string;
};

export type DapitalBatchRun = {
  version?: 1;
  runId: string;
  createdAt: string;
  status: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  schedulerTaskId?: string;
  requestKey?: string;
  pid?: number;
  stage?: ExclusiveBatchRunStage;
  supply?: ExclusiveBatchScriptSupply;
  params: DapitalBatchParams;
  inventoryAtStart?: ExclusiveBatchInventory;
  items?: ExclusiveBatchItem[];
  paths: {
    runDir: string;
    logPath: string;
    exitCodePath: string;
    completedAtPath: string;
    selectionPath?: string;
    resultManifestPath?: string;
  };
  logTail: string;
  exitCode?: number;
  completedAt?: string;
  outputs: Array<{
    number: number;
    variantId?: string;
    videoPath?: string;
    coverPath?: string;
    sizeBytes?: number;
    status?: "done" | "cached" | "failed";
    contractDigest?: string;
    publishAuthority: ExclusivePublishAuthority;
    error?: string;
  }>;
};

type PersistedExclusiveBatchTask = Pick<
  VpsScheduledTask,
  | "id"
  | "label"
  | "kind"
  | "resourceClass"
  | "resourceUnits"
  | "priority"
  | "command"
  | "cwd"
  | "uniqueKey"
  | "maxAttempts"
>;

type ExclusiveBatchPreflightEvidence = {
  version: 1;
  selectionSha256: string;
  workbookSha256: string;
  logSha256: string;
};

type StoredDapitalBatchRun = Omit<
  DapitalBatchRun,
  | "version"
  | "pid"
  | "exitCode"
  | "completedAt"
  | "schedulerTaskId"
  | "stage"
  | "inventoryAtStart"
  | "items"
  | "paths"
> & {
  version: 1;
  schedulerTaskId: string;
  stage: ExclusiveBatchRunStage;
  inventoryAtStart: ExclusiveBatchInventory;
  items: ExclusiveBatchItem[];
  paths: {
    runDir: string;
    logPath: string;
    exitCodePath: string;
    completedAtPath: string;
    selectionPath: string;
    resultManifestPath: string;
  };
  schedulerTask: PersistedExclusiveBatchTask;
  preflightEvidence: ExclusiveBatchPreflightEvidence;
};

export class ExclusiveBatchInventoryError extends Error {
  readonly code = "EXCLUSIVE_INVENTORY_SHORTAGE";

  constructor(
    public readonly requested: number,
    public readonly inventory: ExclusiveBatchInventory,
  ) {
    super(`Requested ${requested} new videos, but only ${inventory.available} quality-approved, unrendered scripts are available.`);
    this.name = "ExclusiveBatchInventoryError";
  }
}

const execFileAsync = promisify(execFile);
const SCRIPT_SUPPLY_CHUNK_SIZE = 3;
// Operator 2026-07-19: production limits removed — effectively unbounded.
const DEFAULT_DAILY_REQUEST_LIMIT_PER_CLIENT = 10_000;
const DEFAULT_ACTIVE_RUN_LIMIT_PER_CLIENT = 4;
const RUN_MANIFEST_MAX_BYTES = 8 * 1024 * 1024;
const RUN_SHA256_PATTERN = /^[a-f0-9]{64}$/;
const RUN_REQUEST_KEY_PATTERN = /^[a-zA-Z0-9._:-]{8,120}$/;

function isRunRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isRunString(value: unknown, max: number, allowEmpty = false): value is string {
  return typeof value === "string" &&
    !value.includes("\0") &&
    value.length <= max &&
    (allowEmpty || value.length > 0);
}

function isRunTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  ) {
    return false;
  }
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === value;
}

function invalidRunManifest(runPath: string, reason: string): never {
  throw new Error(`Exclusive batch run manifest at ${runPath} is malformed: ${reason}.`);
}

class StaleExclusiveBatchRunError extends Error {
  constructor(runPath: string) {
    super(
      `Exclusive batch run manifest at ${runPath} is incompatible with the current server-owned client workbook.`,
    );
    this.name = "StaleExclusiveBatchRunError";
  }
}

function assertRunKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  runPath: string,
  context: string,
): void {
  const allowed = new Set([...required, ...optional]);
  const unsupported = Object.keys(value).find((key) => !allowed.has(key));
  if (unsupported) invalidRunManifest(runPath, `${context} contains unsupported field ${unsupported}`);
  const missing = required.find((key) => !Object.hasOwn(value, key));
  if (missing) invalidRunManifest(runPath, `${context} is missing required field ${missing}`);
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function fsErrorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function storedBatchRunPattern(clientId: string): RegExp {
  const escapedClientId = clientId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escapedClientId}-\\d{8}T\\d{6}-[a-z0-9]+$`);
}

function boundedProductionLimit(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

type ExpectedBatchOutput = {
  number: number;
  variantId?: string;
  exactPrefix?: string;
};

export function planExclusiveSupplyChunks(shortage: number): number[] {
  let remaining = Math.max(0, Math.min(60, Math.trunc(shortage)));
  const chunks: number[] = [];
  while (remaining > 0) {
    const size = Math.min(SCRIPT_SUPPLY_CHUNK_SIZE, remaining);
    chunks.push(size);
    remaining -= size;
  }
  return chunks;
}

export function validateExclusiveSupplyRows(
  clientId: ExclusiveBatchClientId,
  rows: readonly ExclusiveScriptRow[],
  expectedCount: number,
): string[] {
  const issues: string[] = [];
  if (rows.length !== expectedCount) {
    issues.push(`script supply returned ${rows.length}/${expectedCount} required scripts`);
  }
  const numbers = new Set<number>();
  const fingerprints = new Set<string>();
  for (const row of rows) {
    const prefix = `script #${row.number}`;
    const fingerprint = exclusiveScriptFingerprint(row.script);
    if (!Number.isInteger(row.number) || row.number < 1) issues.push(`${prefix} has an invalid number`);
    if (numbers.has(row.number)) issues.push(`${prefix} duplicates a script number`);
    if (!fingerprint || fingerprints.has(fingerprint)) issues.push(`${prefix} duplicates script content`);
    numbers.add(row.number);
    if (fingerprint) fingerprints.add(fingerprint);
    issues.push(...exclusiveProductionInventoryRowIssues(clientId, row)
      .map((issue) => `${prefix}: ${issue}`));
    issues.push(...currentExclusiveScriptProvenanceIssues(clientId, row)
      .map((issue) => `${prefix}: ${issue}`));
  }
  return [...new Set(issues)];
}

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

/** Server-owned Remotion worker count per render (env, clamped 1-4). */
function serverRenderConcurrency(): number {
  const parsed = Number(process.env.EXCLUSIVE_RENDER_CONCURRENCY ?? 1);
  return Number.isInteger(parsed) ? Math.max(1, Math.min(4, parsed)) : 1;
}

export function defaultClientBatchParams(clientId: ExclusiveBatchClientId): DapitalBatchParams {
  const defaults = CLIENT_DEFAULTS[clientId] ?? envDefaultsFor(clientId);
  return {
    clientId,
    start: 1,
    limit: 60,
    renderConcurrency: serverRenderConcurrency(),
    xlsxPath: defaults.xlsxPath ? path.resolve(defaults.xlsxPath) : "",
    coverImagePath: defaults.coverImagePath ? path.resolve(defaults.coverImagePath) : "",
    outputDir: path.resolve(defaults.outputDir),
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

export function durableExclusiveSchedulerRoot(rootInput: string): string {
  const root = path.resolve(rootInput);
  return /^\/opt\/parkourforge-releases\/[a-f0-9]{40}$/.test(root)
    ? "/opt/parkourforge-current"
    : root;
}

function schedulerWebRoot(): string {
  return path.join(durableExclusiveSchedulerRoot(repoRoot()), "apps", "web");
}

function batchRoot(clientId: ExclusiveBatchClientId): string {
  return path.join(GENERATED_HISTORY_DIR, "exclusive-client-batches", clientId);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeExclusiveSupplyTextAtomic(filePath, JSON.stringify(value, null, 2), {
    target: "regular-or-absent",
  });
}

async function runInherited(command: string, args: string[], cwd: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(
        `${path.basename(command)} exited ${code ?? `from signal ${signal ?? "unknown"}`}`,
      ));
    });
  });
}

function renderCliArgs(params: {
  scriptPath: string;
  batch: DapitalBatchParams;
  selectionPath: string;
  resultManifestPath: string;
  limit: number;
}): string[] {
  const args = [
    process.execPath,
    "--conditions=react-server",
    "--import",
    "tsx",
    params.scriptPath,
    `--company=${params.batch.clientId}`,
    `--xlsx=${params.selectionPath}`,
    "--start=1",
    `--limit=${params.limit}`,
    `--base-url=${params.batch.baseUrl}`,
    "--script-mode=soft_ad_short",
    `--concurrency=${params.batch.renderConcurrency}`,
    `--result-manifest=${params.resultManifestPath}`,
    "--execute",
  ];
  if (params.batch.coverImagePath) args.push(`--cover=${params.batch.coverImagePath}`);
  if (params.batch.clientId === "dapital") {
    args.push("--auto-repair-gate", "--repair-rounds=1");
  }
  return args;
}

function wrappedSchedulerCommand(params: {
  command: string;
  logPath: string;
  exitCodePath: string;
  completedAtPath: string;
  resultManifestPath: string;
}): string {
  return [
    "set -o pipefail",
    `${params.command} >> ${shellQuote(params.logPath)} 2>&1`,
    "code=$?",
    `if [ "$code" -eq 0 ] && { [ ! -f ${shellQuote(params.resultManifestPath)} ] || ` +
      `[ -L ${shellQuote(params.resultManifestPath)} ] || [ ! -s ${shellQuote(params.resultManifestPath)} ]; }; then`,
    `  printf "%s\\n" ${shellQuote("Exclusive batch runner exited 0 without a non-empty regular result manifest.")} ` +
      `>> ${shellQuote(params.logPath)}`,
    "  code=1",
    "fi",
    `date -u +"%Y-%m-%dT%H:%M:%SZ" > ${shellQuote(params.completedAtPath)}`,
    `printf "%s" "$code" > ${shellQuote(params.exitCodePath)}`,
    "exit \"$code\"",
  ].join("\n");
}

type BatchSchedulerIdentity = Pick<
  StoredDapitalBatchRun,
  "runId" | "params" | "paths" | "supply" | "items"
>;

function persistedSchedulerTaskForRun(run: BatchSchedulerIdentity): PersistedExclusiveBatchTask {
  const webRoot = schedulerWebRoot();
  const commandParts = [
    process.execPath,
    "--conditions=react-server",
    "--import",
    "tsx",
    path.join(webRoot, "lib", "dapitalClientBatch.ts"),
    run.supply
      ? `--run-supply=${run.paths.runDir}`
      : `--run-batch=${run.paths.runDir}`,
  ];
  const command = commandParts.map(shellQuote).join(" ");
  const shellScript = wrappedSchedulerCommand({
    command,
    logPath: run.paths.logPath,
    exitCodePath: run.paths.exitCodePath,
    completedAtPath: run.paths.completedAtPath,
    resultManifestPath: run.paths.resultManifestPath,
  });
  const selectionHash = createHash("sha256")
    .update(
      run.items.map((item) => item.fingerprint).join("\n") ||
      `${run.params.clientId}:${run.params.limit}:${run.supply?.nextScriptNumber ?? run.params.start}`,
    )
    .digest("hex")
    .slice(0, 24);
  return {
    id: `exclusive-${run.runId}`,
    label: run.supply
      ? `${run.params.clientId} supplying ${run.supply.shortage} scripts · then ${run.params.limit} videos`
      : `${run.params.clientId} exclusive batch · ${run.items.length} new videos`,
    kind: "exclusive-batch",
    resourceClass: "render-heavy",
    resourceUnits: 8,
    priority: run.params.clientId === "dapital" ? 90 : 80,
    command: shellScript,
    cwd: webRoot,
    uniqueKey: run.supply
      ? `exclusive-supply:${run.params.clientId}`
      : `exclusive:${run.params.clientId}:${selectionHash}`,
    maxAttempts: 1,
  };
}

function initialBatchLog(run: BatchSchedulerIdentity, task: PersistedExclusiveBatchTask, createdAt: string): string {
  const command = task.command.split("\n")[1]
    ?.replace(/^(.+) >> '.*' 2>&1$/, "$1") ?? "";
  return run.supply
    ? `[${createdAt}] Supplying scripts: reserved ${run.items.length}, generating exactly ${run.supply.shortage} in chunks of ${SCRIPT_SUPPLY_CHUNK_SIZE}, then rendering ${run.params.limit}.\n${command}\n\n`
    : `[${createdAt}] Reserved ${run.items.length} quality-approved scripts for ${run.runId}\n${command}\n\n`;
}

function parseServerBoundBatchParams(
  value: unknown,
  runPath: string,
): DapitalBatchParams {
  if (!isRunRecord(value)) invalidRunManifest(runPath, "params is not an object");
  assertRunKeys(value, [
    "clientId",
    "start",
    "limit",
    "renderConcurrency",
    "xlsxPath",
    "coverImagePath",
    "outputDir",
    "baseUrl",
  ], [], runPath, "params");
  if (typeof value.clientId !== "string" || !isExclusiveBatchClientId(value.clientId)) {
    invalidRunManifest(runPath, "params has an invalid client id");
  }
  const defaults = defaultClientBatchParams(value.clientId as string);
  if (!Number.isInteger(value.start) || (value.start as number) < 1 || (value.start as number) > 1_000_000_000) {
    invalidRunManifest(runPath, "params has an invalid start number");
  }
  if (!Number.isInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 60) {
    invalidRunManifest(runPath, "params has an invalid limit");
  }
  if (
    !Number.isInteger(value.renderConcurrency) ||
    (value.renderConcurrency as number) < 1 ||
    (value.renderConcurrency as number) > 4
  ) {
    invalidRunManifest(runPath, "params render concurrency is not server-owned");
  }
  if (value.xlsxPath !== defaults.xlsxPath || !path.isAbsolute(defaults.xlsxPath)) {
    throw new StaleExclusiveBatchRunError(runPath);
  }
  if (value.outputDir !== defaults.outputDir || !path.isAbsolute(defaults.outputDir)) {
    invalidRunManifest(runPath, "params output directory is not the current server-owned client output directory");
  }
  if (value.coverImagePath !== defaults.coverImagePath) {
    invalidRunManifest(runPath, "params cover image is not server-owned");
  }
  if (value.baseUrl !== defaults.baseUrl) {
    invalidRunManifest(runPath, "params base URL is not server-owned");
  }
  return value as unknown as DapitalBatchParams;
}

function parseRunProvenance(value: unknown, runPath: string, context: string): ExclusiveScriptGenerationProvenance {
  if (!isRunRecord(value)) invalidRunManifest(runPath, `${context} provenance is not an object`);
  assertRunKeys(value, ["version", "scriptSha256", "writer", "reviewer"], [], runPath, `${context} provenance`);
  if (value.version !== "exclusive-script-provenance-v1" ||
      typeof value.scriptSha256 !== "string" || !RUN_SHA256_PATTERN.test(value.scriptSha256)) {
    invalidRunManifest(runPath, `${context} provenance identity is invalid`);
  }
  const parseReceipt = (
    receiptValue: unknown,
    provider: "anthropic-messages" | "openai-responses",
    reviewer: boolean,
  ): void => {
    if (!isRunRecord(receiptValue)) invalidRunManifest(runPath, `${context} ${provider} receipt is not an object`);
    assertRunKeys(
      receiptValue,
      reviewer
        ? ["provider", "model", "endpointOrigin", "attempt", "completedAt", "pass"]
        : ["provider", "model", "endpointOrigin", "attempt", "completedAt"],
      [],
      runPath,
      `${context} ${provider} receipt`,
    );
    if (receiptValue.provider !== provider || !isRunString(receiptValue.model, 256) ||
        !Number.isInteger(receiptValue.attempt) || (receiptValue.attempt as number) < 1 ||
        (receiptValue.attempt as number) > 100 || !isRunTimestamp(receiptValue.completedAt)) {
      invalidRunManifest(runPath, `${context} ${provider} receipt fields are invalid`);
    }
    if (reviewer && receiptValue.pass !== true) {
      invalidRunManifest(runPath, `${context} reviewer receipt did not pass`);
    }
    if (typeof receiptValue.endpointOrigin !== "string") {
      invalidRunManifest(runPath, `${context} ${provider} endpoint origin is invalid`);
    }
    try {
      const endpoint = new URL(receiptValue.endpointOrigin);
      if (endpoint.protocol !== "https:" || endpoint.origin !== receiptValue.endpointOrigin) {
        invalidRunManifest(runPath, `${context} ${provider} endpoint origin is invalid`);
      }
    } catch {
      invalidRunManifest(runPath, `${context} ${provider} endpoint origin is invalid`);
    }
  };
  parseReceipt(value.writer, "anthropic-messages", false);
  parseReceipt(value.reviewer, "openai-responses", true);
  return value as unknown as ExclusiveScriptGenerationProvenance;
}

function parseRunInventory(value: unknown, runPath: string): ExclusiveBatchInventory {
  if (!isRunRecord(value)) invalidRunManifest(runPath, "inventoryAtStart is not an object");
  assertRunKeys(value, ["total", "rendered", "reserved", "available", "invalid"], [], runPath, "inventoryAtStart");
  for (const key of ["total", "rendered", "reserved", "available", "invalid"] as const) {
    if (!Number.isInteger(value[key]) || (value[key] as number) < 0 || (value[key] as number) > 1_000_000) {
      invalidRunManifest(runPath, `inventoryAtStart has an invalid ${key}`);
    }
  }
  if ((value.rendered as number) + (value.reserved as number) +
      (value.available as number) + (value.invalid as number) !== value.total) {
    invalidRunManifest(runPath, "inventoryAtStart totals are inconsistent");
  }
  return value as unknown as ExclusiveBatchInventory;
}

function parseRunItems(
  value: unknown,
  clientId: ExclusiveBatchClientId,
  runPath: string,
): ExclusiveBatchItem[] {
  if (!Array.isArray(value) || value.length > 60) {
    invalidRunManifest(runPath, "items is not a bounded array");
  }
  const numbers = new Set<number>();
  const variants = new Set<string>();
  const fingerprints = new Set<string>();
  return value.map((itemValue, index) => {
    const context = `item ${index}`;
    if (!isRunRecord(itemValue)) invalidRunManifest(runPath, `${context} is not an object`);
    const provenanceRequired = clientId === "dapital" || clientId === "cluely";
    assertRunKeys(
      itemValue,
      [
        "number",
        "angle",
        "variantId",
        "fingerprint",
        "qualityWarnings",
        ...(provenanceRequired ? ["scriptProvenance"] : []),
      ],
      provenanceRequired
        ? ["qualityContractDigest"]
        : ["qualityContractDigest", "scriptProvenance"],
      runPath,
      context,
    );
    if (!Number.isInteger(itemValue.number) || (itemValue.number as number) < 1 ||
        (itemValue.number as number) > 1_000_000_000) {
      invalidRunManifest(runPath, `${context} has an invalid number`);
    }
    if (!isRunString(itemValue.angle, 4_096, true) ||
        !isRunString(itemValue.fingerprint, 128_000) ||
        itemValue.fingerprint !== itemValue.fingerprint.trim() ||
        itemValue.fingerprint !== itemValue.fingerprint.toLowerCase()) {
      invalidRunManifest(runPath, `${context} has invalid script identity text`);
    }
    if (typeof itemValue.variantId !== "string" || !isSafeVariantId(itemValue.variantId)) {
      invalidRunManifest(runPath, `${context} has an unsafe variant id`);
    }
    if (!Array.isArray(itemValue.qualityWarnings) || itemValue.qualityWarnings.length > 100 ||
        itemValue.qualityWarnings.some((warning) => !isRunString(warning, 4_096, true))) {
      invalidRunManifest(runPath, `${context} has invalid quality warnings`);
    }
    if (itemValue.qualityContractDigest !== undefined &&
        (typeof itemValue.qualityContractDigest !== "string" ||
          !RUN_SHA256_PATTERN.test(itemValue.qualityContractDigest))) {
      invalidRunManifest(runPath, `${context} has an invalid visual quality contract digest`);
    }
    const number = itemValue.number as number;
    if (numbers.has(number) || variants.has(itemValue.variantId) || fingerprints.has(itemValue.fingerprint)) {
      invalidRunManifest(runPath, `${context} duplicates a reserved identity`);
    }
    numbers.add(number);
    variants.add(itemValue.variantId);
    fingerprints.add(itemValue.fingerprint);
    if (itemValue.scriptProvenance !== undefined) {
      parseRunProvenance(itemValue.scriptProvenance, runPath, context);
    }
    return itemValue as unknown as ExclusiveBatchItem;
  });
}

function parseRunSupply(
  value: unknown,
  params: DapitalBatchParams,
  paths: StoredDapitalBatchRun["paths"],
  runPath: string,
): ExclusiveBatchScriptSupply {
  if (!isRunRecord(value)) invalidRunManifest(runPath, "supply is not an object");
  assertRunKeys(value, [
    "requestedCount",
    "availableAtStart",
    "shortage",
    "chunkSize",
    "completedCount",
    "nextScriptNumber",
    "stagingDir",
  ], ["completedAt"], runPath, "supply");
  for (const key of ["requestedCount", "availableAtStart", "shortage", "completedCount"] as const) {
    if (!Number.isInteger(value[key]) || (value[key] as number) < 0 || (value[key] as number) > 60) {
      invalidRunManifest(runPath, `supply has an invalid ${key}`);
    }
  }
  if (value.requestedCount !== params.limit || value.chunkSize !== SCRIPT_SUPPLY_CHUNK_SIZE ||
      (value.availableAtStart as number) + (value.shortage as number) !== value.requestedCount ||
      (value.shortage as number) < 1 || (value.completedCount as number) > (value.shortage as number)) {
    invalidRunManifest(runPath, "supply counts are inconsistent");
  }
  if (!Number.isInteger(value.nextScriptNumber) || (value.nextScriptNumber as number) < 1 ||
      (value.nextScriptNumber as number) > 1_000_000_000) {
    invalidRunManifest(runPath, "supply next script number is invalid");
  }
  const expectedStagingDir = path.join(paths.runDir, "script-supply");
  if (value.stagingDir !== expectedStagingDir) {
    invalidRunManifest(runPath, "supply staging directory is not bound to this run");
  }
  if (value.completedAt !== undefined && !isRunTimestamp(value.completedAt)) {
    invalidRunManifest(runPath, "supply completion time is invalid");
  }
  return value as unknown as ExclusiveBatchScriptSupply;
}

function parsePersistedOutputs(
  value: unknown,
  params: DapitalBatchParams,
  runPath: string,
): DapitalBatchRun["outputs"] {
  if (!Array.isArray(value) || value.length > 60) {
    invalidRunManifest(runPath, "outputs is not a bounded array");
  }
  const numbers = new Set<number>();
  const variants = new Set<string>();
  return value.map((outputValue, index) => {
    const context = `output ${index}`;
    if (!isRunRecord(outputValue)) invalidRunManifest(runPath, `${context} is not an object`);
    assertRunKeys(outputValue, ["number", "publishAuthority"], [
      "variantId",
      "videoPath",
      "coverPath",
      "sizeBytes",
      "status",
      "contractDigest",
      "error",
    ], runPath, context);
    if (!Number.isInteger(outputValue.number) || (outputValue.number as number) < 1 ||
        (outputValue.number as number) > 1_000_000_000 || numbers.has(outputValue.number as number)) {
      invalidRunManifest(runPath, `${context} has an invalid or duplicate number`);
    }
    numbers.add(outputValue.number as number);
    if (outputValue.variantId !== undefined) {
      if (typeof outputValue.variantId !== "string" || !isSafeVariantId(outputValue.variantId) ||
          variants.has(outputValue.variantId)) {
        invalidRunManifest(runPath, `${context} has an invalid or duplicate variant`);
      }
      variants.add(outputValue.variantId);
    }
    for (const key of ["videoPath", "coverPath"] as const) {
      const filePath = outputValue[key];
      if (filePath !== undefined && (!isRunString(filePath, 4_096) || !path.isAbsolute(filePath) ||
          (path.dirname(filePath) !== params.outputDir))) {
        invalidRunManifest(runPath, `${context} ${key} is outside the server-owned output directory`);
      }
    }
    if (outputValue.videoPath !== undefined &&
        (typeof outputValue.variantId !== "string" ||
          path.basename(outputValue.videoPath as string) !== `${params.clientId}-${outputValue.variantId}.mp4`)) {
      invalidRunManifest(runPath, `${context} video path is not bound to its exact variant`);
    }
    if (outputValue.coverPath !== undefined &&
        (typeof outputValue.variantId !== "string" ||
          !path.basename(outputValue.coverPath as string).startsWith(`${params.clientId}-${outputValue.variantId}-cover`))) {
      invalidRunManifest(runPath, `${context} cover path is not bound to its exact variant`);
    }
    if (outputValue.sizeBytes !== undefined &&
        (!Number.isInteger(outputValue.sizeBytes) || (outputValue.sizeBytes as number) < 0)) {
      invalidRunManifest(runPath, `${context} size is invalid`);
    }
    if (outputValue.status !== undefined &&
        outputValue.status !== "done" && outputValue.status !== "cached" && outputValue.status !== "failed") {
      invalidRunManifest(runPath, `${context} status is invalid`);
    }
    if (outputValue.contractDigest !== undefined &&
        (typeof outputValue.contractDigest !== "string" || !RUN_SHA256_PATTERN.test(outputValue.contractDigest))) {
      invalidRunManifest(runPath, `${context} contract digest is invalid`);
    }
    if (outputValue.error !== undefined && !isRunString(outputValue.error, 16_384, true)) {
      invalidRunManifest(runPath, `${context} error is invalid`);
    }
    if (!isRunRecord(outputValue.publishAuthority)) {
      invalidRunManifest(runPath, `${context} publish authority is not an object`);
    }
    assertRunKeys(outputValue.publishAuthority, ["readyToPost", "qaStatus", "gateScore"], [], runPath, `${context} publish authority`);
    if (typeof outputValue.publishAuthority.readyToPost !== "boolean" ||
        !["pass", "repair", "fail", "unscored"].includes(String(outputValue.publishAuthority.qaStatus)) ||
        (outputValue.publishAuthority.gateScore !== null &&
          (typeof outputValue.publishAuthority.gateScore !== "number" ||
            !Number.isFinite(outputValue.publishAuthority.gateScore) ||
            outputValue.publishAuthority.gateScore < 0 ||
            outputValue.publishAuthority.gateScore > 100))) {
      invalidRunManifest(runPath, `${context} publish authority fields are invalid`);
    }
    if (outputValue.publishAuthority.readyToPost &&
        ((outputValue.status !== "done" && outputValue.status !== "cached") ||
          outputValue.videoPath === undefined || outputValue.contractDigest === undefined)) {
      invalidRunManifest(runPath, `${context} publish-ready evidence is incomplete`);
    }
    return outputValue as DapitalBatchRun["outputs"][number];
  });
}

function parsePersistedSchedulerTask(
  value: unknown,
  runPath: string,
): PersistedExclusiveBatchTask {
  if (!isRunRecord(value)) invalidRunManifest(runPath, "schedulerTask is not an object");
  assertRunKeys(value, [
    "id",
    "label",
    "kind",
    "resourceClass",
    "resourceUnits",
    "priority",
    "command",
    "cwd",
    "uniqueKey",
    "maxAttempts",
  ], [], runPath, "schedulerTask");
  if (!isRunString(value.id, 256) || !isRunString(value.label, 1_024) ||
      value.kind !== "exclusive-batch" || value.resourceClass !== "render-heavy" ||
      value.resourceUnits !== 8 || !Number.isInteger(value.priority) ||
      !isRunString(value.command, 65_536) || !isRunString(value.cwd, 4_096) || !path.isAbsolute(value.cwd) ||
      !isRunString(value.uniqueKey, 2_048) || value.maxAttempts !== 1) {
    invalidRunManifest(runPath, "schedulerTask fields are invalid");
  }
  return value as unknown as PersistedExclusiveBatchTask;
}

function parseStoredBatchRun(value: unknown, runDirInput: string): StoredDapitalBatchRun {
  const runDir = path.resolve(runDirInput);
  const runPath = path.join(runDir, "run.json");
  if (!isRunRecord(value)) invalidRunManifest(runPath, "root is not an object");
  assertRunKeys(value, [
    "version",
    "runId",
    "createdAt",
    "status",
    "schedulerTaskId",
    "stage",
    "params",
    "inventoryAtStart",
    "items",
    "paths",
    "logTail",
    "outputs",
    "schedulerTask",
    "preflightEvidence",
  ], ["requestKey", "supply"], runPath, "root");
  if (value.version !== 1 || !isRunString(value.runId, 128) || !isRunTimestamp(value.createdAt)) {
    invalidRunManifest(runPath, "version or identity is invalid");
  }
  const params = parseServerBoundBatchParams(value.params, runPath);
  if (!storedBatchRunPattern(params.clientId).test(value.runId) ||
      !value.runId.startsWith(`${params.clientId}-${value.createdAt.replace(/[-:]/g, "").slice(0, 15)}-`)) {
    invalidRunManifest(runPath, "run id is not bound to its client and creation time");
  }
  const expectedRunDir = path.resolve(batchRoot(params.clientId), value.runId);
  if (runDir !== expectedRunDir || path.dirname(runDir) !== path.resolve(batchRoot(params.clientId))) {
    invalidRunManifest(runPath, "run directory is outside the server-owned client batch root");
  }
  if (value.status !== "queued") {
    invalidRunManifest(runPath, "persisted status must remain queued; scheduler and receipts own runtime status");
  }
  if (value.schedulerTaskId !== `exclusive-${value.runId}`) {
    invalidRunManifest(runPath, "scheduler task id is not bound to the run id");
  }
  if (value.requestKey !== undefined &&
      (typeof value.requestKey !== "string" || !RUN_REQUEST_KEY_PATTERN.test(value.requestKey))) {
    invalidRunManifest(runPath, "request key is invalid");
  }
  if (value.stage !== "supplying-scripts" && value.stage !== "rendering") {
    invalidRunManifest(runPath, "stage is invalid");
  }
  if (!isRunRecord(value.paths)) invalidRunManifest(runPath, "paths is not an object");
  assertRunKeys(value.paths, [
    "runDir",
    "logPath",
    "exitCodePath",
    "completedAtPath",
    "selectionPath",
    "resultManifestPath",
  ], [], runPath, "paths");
  const expectedPaths: StoredDapitalBatchRun["paths"] = {
    runDir,
    logPath: path.join(runDir, "batch.log"),
    exitCodePath: path.join(runDir, "exit-code.txt"),
    completedAtPath: path.join(runDir, "completed-at.txt"),
    selectionPath: path.join(
      runDir,
      value.stage === "rendering" && value.supply !== undefined
        ? "selection.rendering.json"
        : "selection.json",
    ),
    resultManifestPath: path.join(runDir, "results.json"),
  };
  for (const [key, expected] of Object.entries(expectedPaths)) {
    if (value.paths[key] !== expected) invalidRunManifest(runPath, `paths.${key} is not bound to this run`);
  }
  const inventoryAtStart = parseRunInventory(value.inventoryAtStart, runPath);
  const items = parseRunItems(value.items, params.clientId, runPath);
  const supply = value.supply === undefined
    ? undefined
    : parseRunSupply(value.supply, params, expectedPaths, runPath);
  if (value.stage === "supplying-scripts" && !supply) {
    invalidRunManifest(runPath, "supplying stage has no supply state");
  }
  if (supply) {
    if (value.stage === "supplying-scripts" &&
        (items.length !== supply.availableAtStart || supply.completedAt !== undefined)) {
      invalidRunManifest(runPath, "active supply selection is inconsistent");
    }
    if (value.stage === "rendering" &&
        (items.length !== supply.requestedCount || supply.completedCount !== supply.shortage ||
          !supply.completedAt)) {
      invalidRunManifest(runPath, "completed supply selection is inconsistent");
    }
    if (supply.availableAtStart !== inventoryAtStart.available) {
      invalidRunManifest(runPath, "supply did not reserve the exact initial available inventory");
    }
  } else if (items.length !== params.limit) {
    invalidRunManifest(runPath, "render selection count does not match the requested limit");
  }
  if (!isRunString(value.logTail, 24_000, true)) {
    invalidRunManifest(runPath, "logTail is invalid");
  }
  const outputs = parsePersistedOutputs(value.outputs, params, runPath);
  const schedulerTask = parsePersistedSchedulerTask(value.schedulerTask, runPath);
  if (!isRunRecord(value.preflightEvidence)) {
    invalidRunManifest(runPath, "preflightEvidence is not an object");
  }
  assertRunKeys(value.preflightEvidence, [
    "version",
    "selectionSha256",
    "workbookSha256",
    "logSha256",
  ], [], runPath, "preflightEvidence");
  if (value.preflightEvidence.version !== 1 ||
      !RUN_SHA256_PATTERN.test(String(value.preflightEvidence.selectionSha256)) ||
      !RUN_SHA256_PATTERN.test(String(value.preflightEvidence.workbookSha256)) ||
      !RUN_SHA256_PATTERN.test(String(value.preflightEvidence.logSha256))) {
    invalidRunManifest(runPath, "preflightEvidence digests are invalid");
  }
  const parsed = {
    ...value,
    params,
    inventoryAtStart,
    items,
    paths: expectedPaths,
    supply,
    outputs,
    schedulerTask,
  } as unknown as StoredDapitalBatchRun;
  const expectedUniqueKey = supply
    ? `exclusive-supply:${params.clientId}`
    : new RegExp(`^exclusive:${params.clientId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:[a-f0-9]{24}$`);
  if (schedulerTask.id !== parsed.schedulerTaskId ||
      schedulerTask.cwd !== schedulerWebRoot() ||
      schedulerTask.priority !== (params.clientId === "dapital" ? 90 : 80) ||
      (typeof expectedUniqueKey === "string"
        ? schedulerTask.uniqueKey !== expectedUniqueKey
        : !expectedUniqueKey.test(schedulerTask.uniqueKey ?? "")) ||
      !schedulerTask.command.includes(shellQuote(expectedPaths.logPath)) ||
      !schedulerTask.command.includes(shellQuote(expectedPaths.exitCodePath)) ||
      !schedulerTask.command.includes(shellQuote(expectedPaths.completedAtPath)) ||
      (supply
        ? !schedulerTask.command.includes(shellQuote(`--run-supply=${expectedPaths.runDir}`))
        : !schedulerTask.command.includes(shellQuote(`--run-batch=${expectedPaths.runDir}`)))) {
    invalidRunManifest(runPath, "schedulerTask is not bound to this server-owned run");
  }
  return parsed;
}

async function assertStoredRunSelectionBinding(
  run: StoredDapitalBatchRun,
  options: { requireQualityContractDigest?: boolean } = {},
): Promise<void> {
  const selectionInfo = await lstat(run.paths.selectionPath).catch((error: unknown) => {
    throw new Error("Exclusive batch selection evidence cannot be inspected.", { cause: error });
  });
  if (!selectionInfo.isFile() || selectionInfo.isSymbolicLink() || selectionInfo.size > 32 * 1024 * 1024) {
    throw new Error("Exclusive batch selection evidence must be a bounded regular file.");
  }
  const raw = await readFile(run.paths.selectionPath, "utf8");
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch (error) {
    throw new Error("Exclusive batch selection evidence is invalid JSON.", { cause: error });
  }
  if (!isRunRecord(document)) {
    throw new Error("Exclusive batch selection evidence is not an object.");
  }
  assertRunKeys(
    document,
    ["companyId", "sourceWorkbook", "createdAt", "scripts"],
    [],
    run.paths.selectionPath,
    "selection root",
  );
  if (document.companyId !== run.params.clientId ||
      document.sourceWorkbook !== run.params.xlsxPath ||
      document.createdAt !== run.createdAt ||
      !Array.isArray(document.scripts)) {
    throw new Error("Exclusive batch selection evidence is not bound to this run.");
  }
  const rows = await readExclusiveScriptWorkbook(run.paths.selectionPath);
  if (rows.length !== run.items.length) {
    throw new Error("Exclusive batch selection evidence does not match the reserved item count.");
  }
  for (const [index, item] of run.items.entries()) {
    const row = rows[index];
    const selectionContractDigest = row?.qualityContract
      ? exclusiveVisualContractDigest(row.qualityContract)
      : undefined;
    const qualityContractDigestRequired = options.requireQualityContractDigest === true &&
      (run.params.clientId === "dapital" || run.params.clientId === "cluely");
    if (qualityContractDigestRequired && !item.qualityContractDigest) {
      throw new Error(
        `Exclusive batch selection item ${index} has no run-pinned visual quality contract digest.`,
      );
    }
    if (!row || row.number !== item.number || row.angle !== item.angle ||
        (row.variantId ?? exclusiveVariantId(row.number, row.angle)) !== item.variantId ||
        exclusiveScriptFingerprint(row.script) !== item.fingerprint ||
        (item.qualityContractDigest !== undefined &&
          selectionContractDigest !== item.qualityContractDigest) ||
        JSON.stringify(row.scriptProvenance) !== JSON.stringify(item.scriptProvenance)) {
      throw new Error(`Exclusive batch selection item ${index} is not bound to its run manifest evidence.`);
    }
    const provenanceIssues = currentExclusiveScriptProvenanceIssues(run.params.clientId, row);
    if (provenanceIssues.length > 0) {
      throw new Error(
        `Exclusive batch selection item ${index} does not have current provider provenance: ` +
        provenanceIssues.join(" "),
      );
    }
  }
}

function intInRange(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(number)));
}

export function normalizeClientBatchParams(
  clientId: ExclusiveBatchClientId,
  input: unknown,
): DapitalBatchParams {
  const defaults = defaultClientBatchParams(clientId);
  const body = typeof input === "object" && input !== null ? input as Record<string, unknown> : {};
  return {
    clientId,
    // Selection is server-authoritative. `start` remains in the persisted shape
    // only so old run manifests and CLI process discovery stay readable.
    start: 1,
    limit: intInRange(body.count ?? body.limit, defaults.limit, 1, 60),
    // Concurrency stays server-owned (env, never the browser): the operator
    // raised it from the historical hard 1 once the 8-core VPS proved idle.
    renderConcurrency: serverRenderConcurrency(),
    // File and network locations are server-authoritative. ParkourForge is
    // intentionally open-access for now, so accepting browser-supplied local
    // paths or base URLs here would expose arbitrary file reads/writes and
    // SSRF through the render CLI.
    xlsxPath: defaults.xlsxPath,
    coverImagePath: defaults.coverImagePath,
    outputDir: defaults.outputDir,
    baseUrl: defaults.baseUrl,
  };
}

export function normalizeDapitalBatchParams(input: unknown): DapitalBatchParams {
  return normalizeClientBatchParams("dapital", input);
}

type InventorySelection = {
  inventory: ExclusiveBatchInventory;
  availableRows: ReservedScriptRow[];
};

type ReservedScriptRow = ExclusiveScriptRow & {
  variantId: string;
  fingerprint: string;
  qualityWarnings: string[];
};

function reserveScriptRow(
  clientId: ExclusiveBatchClientId,
  row: ExclusiveScriptRow,
): ReservedScriptRow {
  const quality = validateExclusiveBatchScript(
    clientId,
    row.script,
    // Same topic-card scope key as exclusiveProductionInventoryRowIssues.
    isTopicAuthoredExclusiveContract(row.qualityContract) ||
      row.qualityContract?.lines.some((line) => Boolean(line.sourceReceiptId))
      ? {
          allowReceiptedExternalFacts: true,
          ...(row.qualityContract?.integrationStyle === "none" ? { contentOnly: true } : {}),
        }
      : (row.qualityContract?.integrationStyle === "none" ? { contentOnly: true } : {}),
  );
  return {
    ...row,
    variantId: row.variantId ?? exclusiveVariantId(row.number, row.angle),
    fingerprint: exclusiveScriptFingerprint(row.script),
    qualityWarnings: quality.warnings,
  };
}

function batchItemFromRow(row: ReservedScriptRow): ExclusiveBatchItem {
  return {
    number: row.number,
    angle: row.angle,
    variantId: row.variantId,
    fingerprint: row.fingerprint,
    ...(row.qualityContract
      ? { qualityContractDigest: exclusiveVisualContractDigest(row.qualityContract) }
      : {}),
    qualityWarnings: row.qualityWarnings,
    ...(row.scriptProvenance ? { scriptProvenance: row.scriptProvenance } : {}),
  };
}

function selectionDocument(params: {
  clientId: ExclusiveBatchClientId;
  sourceWorkbook: string;
  createdAt: string;
  rows: readonly ReservedScriptRow[];
}): Record<string, unknown> {
  return {
    companyId: params.clientId,
    sourceWorkbook: params.sourceWorkbook,
    createdAt: params.createdAt,
    scripts: params.rows.map((row) => ({
      number: row.number,
      angle: row.angle,
      script: row.script,
      variantId: row.variantId,
      ...(row.qualityContract ? { qualityContract: row.qualityContract } : {}),
      ...(row.scriptProvenance ? { scriptProvenance: row.scriptProvenance } : {}),
    })),
  };
}

async function reservedVariantIds(clientId: ExclusiveBatchClientId): Promise<Set<string>> {
  const entries = await readdir(batchRoot(clientId), { withFileTypes: true }).catch((error: unknown) => {
    if (fsErrorCode(error) === "ENOENT") return [];
    throw error;
  });
  // Scheduler state is paid-work coordination state. Corruption or an I/O
  // error must block new reservations instead of being reinterpreted as an
  // empty scheduler that can select the same scripts again.
  const scheduler = await readVpsSchedulerState();
  const schedulerStatus = new Map(scheduler.tasks.map((task) => [task.id, task.status]));
  const reserved = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(`${clientId}-`)) continue;
    const runDir = path.join(batchRoot(clientId), entry.name);
    let run: StoredDapitalBatchRun;
    try {
      run = await readRunJson(runDir);
    } catch (error) {
      // A run created against a retired server-owned workbook cannot reserve
      // anything in today's workbook once its immutable terminal receipts
      // prove that no paid work remains active. Keep fail-closed behavior for
      // stale runs without those receipts and for every other corruption.
      if (error instanceof StaleExclusiveBatchRunError &&
          await hasTerminalStoredRunReceipt(runDir)) {
        console.warn(error.message);
        continue;
      }
      throw error;
    }
    if (!run?.items?.length) continue;
    const hasExitCode = await readExitCode(run.paths.exitCodePath).then((value) => value !== undefined);
    if (hasExitCode) continue;
    const status = run.schedulerTaskId ? schedulerStatus.get(run.schedulerTaskId) : run.status;
    if (status === "failed" || status === "cancelled" || status === "completed") continue;
    // An absent scheduler task is ambiguous after state loss or a crash.
    // Keep its selection reserved until a durable exit code or an explicit
    // terminal task state proves it safe to reuse; operators can reconcile a
    // true orphan without risking duplicate provider spend.
    for (const item of run.items) reserved.add(item.variantId);
  }
  return reserved;
}

async function buildInventorySelection(
  params: DapitalBatchParams,
  assessmentOptions: ExclusiveCurrentInventoryAssessmentOptions = {},
): Promise<InventorySelection> {
  const rows = await readExclusiveScriptWorkbook(params.xlsxPath);
  const productionInventory = await assessCurrentExclusiveProductionInventory(
    params.clientId,
    rows,
    assessmentOptions,
  );
  const readyVariantIds = new Set(listReadyRenderArtifactVariantIds(params.clientId));
  const reserved = await reservedVariantIds(params.clientId);
  let rendered = 0;
  let reservedCount = 0;
  const availableRows: InventorySelection["availableRows"] = [];
  for (const row of productionInventory.producibleRows) {
    const fingerprint = exclusiveScriptFingerprint(row.script);
    const quality = validateExclusiveBatchScript(
      params.clientId,
      row.script,
      // Same topic-card scope key as exclusiveProductionInventoryRowIssues.
      isTopicAuthoredExclusiveContract(row.qualityContract) ||
        row.qualityContract?.lines.some((line) => Boolean(line.sourceReceiptId))
        ? {
            allowReceiptedExternalFacts: true,
            ...(row.qualityContract?.integrationStyle === "none" ? { contentOnly: true } : {}),
          }
        : (row.qualityContract?.integrationStyle === "none" ? { contentOnly: true } : {}),
    );
    const variantId = row.variantId ?? exclusiveVariantId(row.number, row.angle);
    if (readyVariantIds.has(variantId)) {
      rendered += 1;
      continue;
    }
    if (reserved.has(variantId)) {
      reservedCount += 1;
      continue;
    }
    availableRows.push({ ...row, variantId, fingerprint, qualityWarnings: quality.warnings });
  }
  return {
    inventory: {
      total: rows.length,
      rendered,
      reserved: reservedCount,
      available: availableRows.length,
      invalid: productionInventory.invalid,
    },
    availableRows,
  };
}

export async function getClientBatchInventory(
  clientId: ExclusiveBatchClientId,
  input?: unknown,
  assessmentOptions: ExclusiveCurrentInventoryAssessmentOptions = {},
): Promise<ExclusiveBatchInventory> {
  const params = normalizeClientBatchParams(clientId, input ?? {});
  return (await buildInventorySelection(params, assessmentOptions)).inventory;
}

async function withSelectionLock<T>(clientId: string, callback: () => Promise<T>): Promise<T> {
  const root = batchRoot(clientId);
  await mkdir(root, { recursive: true });
  const deadline = Date.now() + 10_000;
  while (true) {
    const lock = await acquireExclusiveGenerationLock({
      scopedVariantId: `batch-selection-${clientId}`,
      rootDir: root,
      staleMs: 2 * 60 * 1000,
    });
    if (lock.acquired) {
      try {
        return await callback();
      } finally {
        await lock.release();
      }
    }
    if (Date.now() >= deadline) {
      throw new Error("Exclusive batch selection is busy; retry in a moment.");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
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

async function hasTerminalStoredRunReceipt(runDir: string): Promise<boolean> {
  const exitCodePath = path.join(runDir, "exit-code.txt");
  const completedAtPath = path.join(runDir, "completed-at.txt");
  try {
    const [exitInfo, completedInfo] = await Promise.all([
      lstat(exitCodePath),
      lstat(completedAtPath),
    ]);
    if (
      !exitInfo.isFile() || exitInfo.isSymbolicLink() || exitInfo.size > 32 ||
      !completedInfo.isFile() || completedInfo.isSymbolicLink() || completedInfo.size > 128
    ) {
      return false;
    }
    const [exitRaw, completedRaw] = await Promise.all([
      readFile(exitCodePath, "utf8"),
      readFile(completedAtPath, "utf8"),
    ]);
    const exitCode = Number(exitRaw.trim());
    const completedAt = completedRaw.trim();
    return Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255 &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(completedAt) &&
      Number.isFinite(new Date(completedAt).getTime());
  } catch {
    return false;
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
          const variantId = buildVariantId(normalizedNumber, String(row.angle ?? ""));
          return {
            number: normalizedNumber,
            variantId,
            exactPrefix: `${params.clientId}-${variantId}`,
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

type BatchResultManifest = {
  results?: Array<{
    number?: unknown;
    variantId?: unknown;
    status?: unknown;
    outputPath?: unknown;
    qaStatus?: unknown;
    gateScore?: unknown;
    publishReady?: unknown;
    contractDigest?: unknown;
    error?: unknown;
  }>;
};

type BatchResultEntry = NonNullable<BatchResultManifest["results"]>[number];

const EXCLUSIVE_CONTRACT_DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const MAX_PUBLISHED_VARIANT_ID_LENGTH = 160;

function validatedContractDigest(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !EXCLUSIVE_CONTRACT_DIGEST_PATTERN.test(value)) {
    throw new Error(`${label} contract digest is not a lowercase SHA-256 digest.`);
  }
  return value;
}

function isOwnedPublishedVariant(candidate: string, requestedVariant: string): boolean {
  if (
    candidate.length > MAX_PUBLISHED_VARIANT_ID_LENGTH ||
    !isSafeVariantId(candidate)
  ) {
    return false;
  }
  if (candidate === requestedVariant) return true;
  if (!candidate.startsWith(`${requestedVariant}-`)) return false;
  return /^(?:-repair[1-9]\d*)+$/.test(candidate.slice(requestedVariant.length));
}

function publishedVariantForResult(
  item: ExclusiveBatchItem,
  result: BatchResultEntry | undefined,
): string {
  if (result && Number(result.number) !== item.number) {
    throw new Error(
      `Batch result is bound to script #${String(result.number)}, not reserved script #${item.number}.`,
    );
  }
  if (result?.variantId === undefined) return item.variantId;
  if (
    typeof result.variantId !== "string" ||
    !isOwnedPublishedVariant(result.variantId, item.variantId)
  ) {
    throw new Error(
      `Batch result variant ${String(result.variantId)} does not belong to reserved variant ${item.variantId}.`,
    );
  }
  return result.variantId;
}

function validatedManifestResults(
  value: unknown,
  items: readonly ExclusiveBatchItem[],
): BatchResultEntry[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Batch result manifest must be an object.");
  }
  const results = (value as BatchResultManifest).results;
  if (results === undefined) return [];
  if (!Array.isArray(results)) {
    throw new Error("Batch result manifest results must be an array.");
  }
  const expectedNumbers = new Set(items.map((item) => item.number));
  const seenNumbers = new Set<number>();
  const seenVariants = new Set<string>();
  for (const [index, result] of results.entries()) {
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new Error(`Batch result manifest entry ${index + 1} must be an object.`);
    }
    if (!Number.isInteger(result.number) || Number(result.number) < 1) {
      throw new Error(`Batch result manifest entry ${index + 1} has an invalid script number.`);
    }
    if (
      typeof result.variantId !== "string" ||
      result.variantId.length > MAX_PUBLISHED_VARIANT_ID_LENGTH ||
      !isSafeVariantId(result.variantId)
    ) {
      throw new Error(`Batch result manifest entry ${index + 1} has an unsafe variant id.`);
    }
    const number = Number(result.number);
    if (seenVariants.has(result.variantId)) {
      throw new Error(`Batch result manifest has duplicate variant ${result.variantId}.`);
    }
    if (seenNumbers.has(number)) {
      throw new Error(`Batch result manifest has duplicate script number ${number}.`);
    }
    seenVariants.add(result.variantId);
    seenNumbers.add(number);
    if (!expectedNumbers.has(number)) {
      throw new Error(`Batch result manifest script #${number} is outside this reserved run.`);
    }
  }
  return results;
}

async function validatePublishedOutputFile(params: {
  outputDir: string;
  clientId: string;
  variantId: string;
  outputPath: unknown;
}): Promise<{ filePath: string; sizeBytes: number } | undefined> {
  if (params.outputPath === undefined || params.outputPath === null) return undefined;
  if (typeof params.outputPath !== "string" || !path.isAbsolute(params.outputPath)) {
    throw new Error("Batch result outputPath must be an absolute server-owned render path.");
  }

  const expectedName = `${params.clientId}-${params.variantId}.mp4`;
  const resolvedOutputDir = path.resolve(params.outputDir);
  const resolvedOutputPath = path.resolve(params.outputPath);
  if (path.basename(resolvedOutputPath) !== expectedName) {
    throw new Error(
      `Batch result output filename does not match ${params.clientId}/${params.variantId}.`,
    );
  }

  const realOutputDir = await realpath(resolvedOutputDir);
  const lexicalParent = path.dirname(resolvedOutputPath);
  if (lexicalParent !== resolvedOutputDir && lexicalParent !== realOutputDir) {
    throw new Error("Batch result outputPath is outside the server-authoritative output directory.");
  }

  const info = await lstat(resolvedOutputPath).catch((error: unknown) => {
    if (fsErrorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (!info) return undefined;
  if (info.isSymbolicLink()) {
    throw new Error("Batch result outputPath must not be a symbolic link.");
  }
  if (!info.isFile() || info.size <= 0) return undefined;

  const realOutputPath = await realpath(resolvedOutputPath);
  if (realOutputPath !== path.join(realOutputDir, expectedName)) {
    throw new Error("Batch result outputPath escapes the server-authoritative output directory.");
  }
  return { filePath: resolvedOutputPath, sizeBytes: info.size };
}

function fallbackPublishedVariant(
  expected: ExpectedBatchOutput,
  candidate: unknown,
): string {
  if (
    typeof candidate !== "string" ||
    candidate.length > MAX_PUBLISHED_VARIANT_ID_LENGTH ||
    !isSafeVariantId(candidate)
  ) {
    throw new Error("Ready artifact has an unsafe publish variant id.");
  }
  if (expected.variantId) {
    if (!isOwnedPublishedVariant(candidate, expected.variantId)) {
      throw new Error(
        `Ready artifact variant ${candidate} does not belong to expected variant ${expected.variantId}.`,
      );
    }
  } else if (!candidate.startsWith(`xlsx-${String(expected.number).padStart(3, "0")}-`)) {
    throw new Error(`Ready artifact variant ${candidate} does not belong to script #${expected.number}.`);
  }
  return candidate;
}

async function findOutputs(
  params: DapitalBatchParams,
  items?: ExclusiveBatchItem[],
  resultManifestPath?: string,
): Promise<DapitalBatchRun["outputs"]> {
  if (items?.length && resultManifestPath) {
    const manifest = await readFile(resultManifestPath, "utf8")
      .then((raw) => JSON.parse(raw) as BatchResultManifest)
      .catch(() => ({ results: [] } as BatchResultManifest));
    const results = validatedManifestResults(manifest, items);
    const byNumber = new Map(results.map((result) => [Number(result.number), result]));
    const authoritativeArtifactsByFile = new Map(
      listReadyRenderArtifactsForCompany(params.clientId, params.outputDir)
        .map((artifact) => [path.resolve(artifact.filePath), artifact] as const),
    );
    const outputEntries = await readdir(params.outputDir).catch(() => []);
    return await Promise.all(items.map(async (item) => {
      const result = byNumber.get(item.number);
      const publishedVariant = publishedVariantForResult(item, result);
      const contractDigest = validatedContractDigest(
        result?.contractDigest,
        `Batch result ${params.clientId}/${publishedVariant}`,
      );
      const status = result?.status === "done" || result?.status === "cached" || result?.status === "failed"
        ? result.status
        : undefined;
      const rawPublishAuthority = exclusiveBatchResultPublishAuthority(result ?? {});
      if (rawPublishAuthority.readyToPost && status !== "done" && status !== "cached") {
        throw new Error(
          `Publish-ready batch result ${params.clientId}/${publishedVariant} must have done or cached status.`,
        );
      }
      const output = await validatePublishedOutputFile({
        outputDir: params.outputDir,
        clientId: params.clientId,
        variantId: publishedVariant,
        outputPath: result?.outputPath,
      });
      if (rawPublishAuthority.readyToPost && contractDigest && output) {
        const artifact = authoritativeArtifactsByFile.get(path.resolve(output.filePath));
        if (!artifact) {
          throw new Error(
            `Publish-ready batch result ${params.clientId}/${publishedVariant} has no authoritative ready artifact for its exact MP4.`,
          );
        }
        if (
          artifact.pipeline !== "exclusive" ||
          artifact.companyId?.trim().toLowerCase() !== params.clientId.trim().toLowerCase() ||
          artifact.variantId !== publishedVariant
        ) {
          throw new Error(
            `Publish-ready batch result ${params.clientId}/${publishedVariant} does not match its authoritative artifact binding.`,
          );
        }
        if (
          artifact.qaStatus !== rawPublishAuthority.qaStatus ||
          artifact.gateScore !== rawPublishAuthority.gateScore
        ) {
          throw new Error(
            `Publish-ready batch result ${params.clientId}/${publishedVariant} gate authority does not match its authoritative artifact.`,
          );
        }
        if (!authoritativeReadyArtifactVariantIds(artifact, params.outputDir).includes(item.variantId)) {
          throw new Error(
            `Publish-ready batch result ${params.clientId}/${publishedVariant} does not have an authoritative repair lineage for reserved variant ${item.variantId}.`,
          );
        }
        if (artifact.metadata.contractDigest !== contractDigest) {
          throw new Error(
            `Publish-ready batch result ${params.clientId}/${publishedVariant} contract digest does not match its authoritative artifact.`,
          );
        }
      }
      const publishAuthority = exclusivePublishAuthority({
        readyToPost: rawPublishAuthority.readyToPost && Boolean(contractDigest && output),
        qaStatus: rawPublishAuthority.qaStatus,
        gateScore: rawPublishAuthority.gateScore,
      });
      const coverPrefix = `${params.clientId}-${publishedVariant}-cover`;
      const coverName = outputEntries
        .find((entry) => entry.startsWith(coverPrefix) && /\.(?:png|jpg|jpeg)$/i.test(entry));
      return {
        number: item.number,
        variantId: publishedVariant,
        videoPath: publishAuthority.readyToPost ? output?.filePath : undefined,
        coverPath: coverName ? path.join(params.outputDir, coverName) : undefined,
        sizeBytes: output?.sizeBytes,
        status,
        contractDigest,
        publishAuthority,
        error: typeof result?.error === "string"
          ? result.error
          : rawPublishAuthority.readyToPost && !contractDigest
            ? "Publish-ready batch result is missing its authoritative contract digest."
            : undefined,
      };
    }));
  }
  const outputs: DapitalBatchRun["outputs"] = [];
  const entries = await readdir(params.outputDir).catch(() => []);
  const readyArtifactsByPath = new Map(
    listReadyRenderArtifactsForCompany(params.clientId, params.outputDir)
      .map((artifact) => [path.resolve(artifact.filePath), artifact] as const),
  );
  for (const expected of await expectedOutputsForParams(params)) {
    const numberPrefix = `${params.clientId}-xlsx-${String(expected.number).padStart(3, "0")}-`;
    const idPrefix = expected.exactPrefix ?? numberPrefix;
    const videoName = entries.find((entry) =>
      readyArtifactsByPath.has(path.resolve(params.outputDir, entry)) &&
      entry.startsWith(idPrefix) && entry.endsWith(".mp4"));
    const artifact = videoName
      ? readyArtifactsByPath.get(path.resolve(params.outputDir, videoName))
      : undefined;
    const publishedVariant = artifact
      ? fallbackPublishedVariant(expected, artifact.variantId)
      : undefined;
    const contractDigest = validatedContractDigest(
      artifact?.metadata.contractDigest,
      `Ready artifact ${params.clientId}/${publishedVariant ?? expected.number}`,
    );
    const output = publishedVariant && videoName
      ? await validatePublishedOutputFile({
          outputDir: params.outputDir,
          clientId: params.clientId,
          variantId: publishedVariant,
          outputPath: path.join(params.outputDir, videoName),
        })
      : undefined;
    const coverPrefix = publishedVariant
      ? `${params.clientId}-${publishedVariant}-cover`
      : idPrefix;
    const coverName = entries.find((entry) =>
      entry.startsWith(coverPrefix) && /-cover\.(?:png|jpg|jpeg)$/i.test(entry));
    const publishAuthority = exclusivePublishAuthority({
      readyToPost: Boolean(output && artifact?.readyToPost && contractDigest),
      qaStatus: artifact?.qaStatus,
      gateScore: artifact?.gateScore,
    });
    outputs.push({
      number: expected.number,
      variantId: publishedVariant,
      videoPath: publishAuthority.readyToPost ? output?.filePath : undefined,
      coverPath: coverName ? path.join(params.outputDir, coverName) : undefined,
      sizeBytes: output?.sizeBytes,
      contractDigest,
      publishAuthority,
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

async function readRunJson(runDirInput: string): Promise<StoredDapitalBatchRun> {
  const runDir = path.resolve(runDirInput);
  const runPath = path.join(runDir, "run.json");
  const directoryInfo = await lstat(runDir).catch((error: unknown) => {
    throw new Error(`Could not inspect exclusive batch run directory ${runDir}.`, { cause: error });
  });
  const realParent = await realpath(path.dirname(runDir));
  const expectedRealRunDir = path.join(realParent, path.basename(runDir));
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() ||
      await realpath(runDir) !== expectedRealRunDir) {
    throw new Error(`Exclusive batch run directory ${runDir} must be a real server-owned directory.`);
  }
  const runInfo = await lstat(runPath).catch((error: unknown) => {
    throw new Error(`Could not inspect exclusive batch run manifest ${runPath}.`, { cause: error });
  });
  if (!runInfo.isFile() || runInfo.isSymbolicLink() || runInfo.size > RUN_MANIFEST_MAX_BYTES) {
    throw new Error(`Exclusive batch run manifest ${runPath} must be a bounded regular file.`);
  }
  const raw = await readFile(runPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Exclusive batch run manifest at ${runPath} is invalid JSON.`, { cause: error });
  }
  const run = parseStoredBatchRun(parsed, runDir);
  await assertStoredRunSelectionBinding(run);
  return run;
}

async function writeRunJson(runDir: string, run: StoredDapitalBatchRun): Promise<void> {
  const parsed = parseStoredBatchRun(run, runDir);
  await writeJsonAtomic(path.join(runDir, "run.json"), parsed);
}

async function publishInitialRunDirectory(params: {
  stagingRunDir: string;
  runDir: string;
  run: StoredDapitalBatchRun;
  selection: Record<string, unknown>;
  log: string;
}): Promise<void> {
  const parsed = parseStoredBatchRun(params.run, params.runDir);
  await mkdir(params.stagingRunDir);
  await writeJsonAtomic(path.join(params.stagingRunDir, "selection.json"), params.selection);
  await writeExclusiveSupplyTextAtomic(
    path.join(params.stagingRunDir, "batch.log"),
    params.log,
    { target: "regular-or-absent" },
  );
  await writeJsonAtomic(path.join(params.stagingRunDir, "run.json"), parsed);
  await rename(params.stagingRunDir, params.runDir);
  const parentHandle = await open(path.dirname(params.runDir), "r");
  try {
    await parentHandle.sync();
  } finally {
    await parentHandle.close();
  }
}

async function readOrphanEvidenceFile(filePath: string, label: string): Promise<Buffer> {
  const info = await lstat(filePath).catch((error: unknown) => {
    throw new Error(`Exclusive batch orphan ${label} cannot be verified.`, { cause: error });
  });
  if (!info.isFile() || info.isSymbolicLink() || info.size > 32 * 1024 * 1024) {
    throw new Error(`Exclusive batch orphan ${label} is not a bounded regular file.`);
  }
  return readFile(filePath);
}

async function assertNoOrphanPathEvidence(filePath: string, label: string): Promise<void> {
  const info = await lstat(filePath).catch((error: unknown) => {
    if (fsErrorCode(error) === "ENOENT") return null;
    throw new Error(`Exclusive batch orphan ${label} cannot be verified.`, { cause: error });
  });
  if (info) {
    throw new Error(`Exclusive batch orphan has ambiguous ${label}; refusing scheduler resubmission.`);
  }
}

async function assertNoLiveOrphanProcess(run: StoredDapitalBatchRun): Promise<void> {
  if (process.env.VERCEL) {
    throw new Error("Exclusive batch orphan process identity cannot be proven on Vercel; refusing scheduler resubmission.");
  }
  const stdout = await execFileAsync("ps", ["-eo", "args="], { maxBuffer: 4 * 1024 * 1024 })
    .then((result) => result.stdout)
    .catch((error: unknown) => {
      throw new Error("Exclusive batch orphan process discovery failed; refusing scheduler resubmission.", {
        cause: error,
      });
    });
  if (stdout.split("\n").some((command) =>
    command.includes(run.paths.runDir) || command.includes(run.paths.selectionPath))) {
    throw new Error("Exclusive batch orphan has live process evidence; refusing scheduler resubmission.");
  }
}

async function reconcileSameKeyBatchOrphan(
  clientId: ExclusiveBatchClientId,
  runId: string,
): Promise<DapitalBatchRun> {
  const runDir = path.resolve(batchRoot(clientId), runId);
  const run = await readRunJson(runDir);
  const scheduler = await readVpsSchedulerState();
  const sameTask = scheduler.tasks.find((task) => task.id === run.schedulerTaskId);
  if (sameTask) {
    return readClientBatchRun(clientId, runId);
  }
  if (run.status !== "queued" || run.outputs.length > 0 || run.logTail !== "") {
    throw new Error("Exclusive batch orphan manifest has ambiguous start or output state; refusing scheduler resubmission.");
  }
  const conflictingTask = scheduler.tasks.find((task) =>
    task.uniqueKey === run.schedulerTask.uniqueKey &&
    (task.status === "queued" || task.status === "running" || task.status === "paused"));
  if (conflictingTask) {
    throw new Error(
      `Exclusive batch orphan scheduler key is owned by ${conflictingTask.id}; refusing scheduler resubmission.`,
    );
  }

  await assertNoOrphanPathEvidence(run.paths.exitCodePath, "exit-code evidence");
  await assertNoOrphanPathEvidence(run.paths.completedAtPath, "completion evidence");
  await assertNoOrphanPathEvidence(run.paths.resultManifestPath, "result-manifest evidence");
  await assertNoOrphanPathEvidence(path.join(run.paths.runDir, "script-supply"), "supply transaction evidence");
  const [selectionRaw, workbookRaw, logRaw] = await Promise.all([
    readOrphanEvidenceFile(run.paths.selectionPath, "selection"),
    readOrphanEvidenceFile(run.params.xlsxPath, "workbook"),
    readOrphanEvidenceFile(run.paths.logPath, "preflight log"),
  ]);
  if (sha256(selectionRaw) !== run.preflightEvidence.selectionSha256 ||
      sha256(workbookRaw) !== run.preflightEvidence.workbookSha256 ||
      sha256(logRaw) !== run.preflightEvidence.logSha256) {
    throw new Error("Exclusive batch orphan preflight evidence changed; refusing scheduler resubmission.");
  }
  await assertNoLiveOrphanProcess(run);

  const currentExpectedTask = persistedSchedulerTaskForRun(run);
  if (JSON.stringify(run.schedulerTask) !== JSON.stringify(currentExpectedTask)) {
    throw new Error(
      "Exclusive batch orphan prebuilt task no longer matches the current release; refusing scheduler resubmission.",
    );
  }

  const enqueued = await enqueueVpsSchedulerTask(run.schedulerTask);
  if (enqueued.task.id !== run.schedulerTaskId) {
    throw new Error(
      `Exclusive batch orphan scheduler key resolved to ${enqueued.task.id}; refusing ambiguous resubmission.`,
    );
  }
  return readClientBatchRun(clientId, runId);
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
    throw new Error(`Active ${clientId} CLI batch ${runId} was not found.`);
  }
  if (!storedBatchRunPattern(clientId).test(runId)) {
    throw new Error(`Invalid ${clientId} batch run id.`);
  }
  const clientRoot = path.resolve(batchRoot(clientId));
  const runDir = path.resolve(clientRoot, runId);
  if (path.dirname(runDir) !== clientRoot) {
    throw new Error(`Invalid ${clientId} batch run path.`);
  }
  const run = await readRunJson(runDir);
  if (run.runId !== runId || run.params.clientId !== clientId) {
    throw new Error(`Batch run manifest identity does not match ${clientId}/${runId}.`);
  }
  const paths = run.paths;
  const params = run.params;
  const exitCode = await readExitCode(paths.exitCodePath);
  const completedAt = await readCompletedAt(paths.completedAtPath);
  const schedulerTask = run.schedulerTaskId
    ? (await readVpsSchedulerState()).tasks.find((task) => task.id === run.schedulerTaskId)
    : undefined;
  const outputs = await findOutputs(params, run.items, paths.resultManifestPath);
  const hasCompleteSupplyEvidence = !run.supply || (
    run.stage === "rendering" &&
    run.supply.completedCount === run.supply.shortage &&
    Boolean(run.supply.completedAt)
  );
  const hasCompleteOutputEvidence =
    run.stage === "rendering" &&
    hasCompleteSupplyEvidence &&
    run.items.length === params.limit &&
    outputs.length === params.limit &&
    outputs.every((output) =>
      // Operator speed mode ships unscored renders by design; a fully
      // rendered batch must not read as "failed" just because the gate was
      // skipped. Delivery evidence (file, size, digest) is still required.
      (process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1"
        ? true
        : output.publishAuthority.readyToPost === true &&
          output.publishAuthority.qaStatus === "pass" &&
          typeof output.publishAuthority.gateScore === "number" &&
          output.publishAuthority.gateScore >= 85) &&
      (output.status === "done" || output.status === "cached") &&
      typeof output.videoPath === "string" && output.videoPath.length > 0 &&
      typeof output.sizeBytes === "number" && output.sizeBytes > 0 &&
      typeof output.contractDigest === "string" && RUN_SHA256_PATTERN.test(output.contractDigest)
    );
  const status = exitCode === undefined
    ? schedulerTask?.status === "queued" || schedulerTask?.status === "running" ||
      schedulerTask?.status === "paused" || schedulerTask?.status === "cancelled" ||
      schedulerTask?.status === "failed"
      ? schedulerTask.status
      : schedulerTask?.status === "completed" ? "failed" : run.status
    : exitCode === 0 && Boolean(completedAt) && hasCompleteOutputEvidence
      ? "completed"
      : "failed";
  const {
    schedulerTask: _schedulerTask,
    preflightEvidence: _preflightEvidence,
    ...publicRun
  } = run;
  return {
    ...publicRun,
    params,
    paths,
    status,
    exitCode,
    completedAt,
    logTail: await readTail(paths.logPath),
    outputs,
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
  const entries = await readdir(root).catch((error: unknown) => {
    if (fsErrorCode(error) === "ENOENT") return [];
    throw error;
  });
  const pattern = storedBatchRunPattern(clientId);
  const storedRunEntries = entries.filter((entry) => pattern.test(entry));
  const storedRunResults = await Promise.allSettled(
    storedRunEntries.map((entry) => readClientBatchRun(clientId, entry)),
  );
  const storedRuns: DapitalBatchRun[] = [];
  for (const [index, result] of storedRunResults.entries()) {
    if (result.status === "fulfilled") {
      storedRuns.push(result.value);
      continue;
    }
    // A server-owned workbook can legitimately move between releases. Keep
    // strict validation for direct reads and every other malformed manifest,
    // but do not let one incompatible historical receipt disable today's
    // client controls and all otherwise valid run history.
    const staleRunDir = path.join(root, storedRunEntries[index]!);
    if (result.reason instanceof StaleExclusiveBatchRunError &&
        await hasTerminalStoredRunReceipt(staleRunDir)) {
      console.warn(result.reason.message);
      continue;
    }
    throw result.reason;
  }
  const cliRuns = await listActiveCliClientBatchRuns(clientId);
  const storedSelectionPaths = new Set(storedRuns.flatMap((run) =>
    run?.paths.selectionPath ? [path.resolve(run.paths.selectionPath)] : []));
  const independentCliRuns = cliRuns.filter((run) =>
    !storedSelectionPaths.has(path.resolve(run.params.xlsxPath)));
  return [...independentCliRuns, ...storedRuns]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export async function listDapitalBatchRuns(): Promise<DapitalBatchRun[]> {
  return listClientBatchRuns("dapital");
}

function supplyChunkPaths(supply: ExclusiveBatchScriptSupply, chunkIndex: number): {
  stagingPath: string;
  markerPath: string;
  transactionPointerPath: string;
} {
  const suffix = String(chunkIndex + 1).padStart(3, "0");
  return {
    stagingPath: path.join(supply.stagingDir, `chunk-${suffix}.json`),
    markerPath: path.join(supply.stagingDir, `chunk-${suffix}.complete.json`),
    transactionPointerPath: path.join(supply.stagingDir, `chunk-${suffix}.transaction.json`),
  };
}

async function supplyTransactionDirFromPointer(pointerPath: string): Promise<string | null> {
  let pointerRaw: string;
  try {
    pointerRaw = await readExclusiveSupplyRegularFile(pointerPath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const parsed = JSON.parse(pointerRaw) as {
    version?: unknown;
    transactionDir?: unknown;
    previousTransactionDir?: unknown;
  };
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Automatic script supply transaction pointer is malformed.");
  }
  const keys = Object.keys(parsed).sort();
  const allowedKeys = new Set(["version", "transactionDir", "previousTransactionDir"]);
  if (
    keys.some((key) => !allowedKeys.has(key)) ||
    parsed.version !== 1 ||
    (parsed.previousTransactionDir !== undefined && typeof parsed.previousTransactionDir !== "string")
  ) {
    throw new Error("Automatic script supply transaction pointer is malformed.");
  }
  if (typeof parsed.transactionDir !== "string") {
    throw new Error("Automatic script supply transaction pointer is malformed.");
  }
  const transactionDir = path.resolve(parsed.transactionDir);
  if (
    path.dirname(transactionDir) !== path.dirname(path.resolve(pointerPath)) ||
    !/^transaction-\d{3}-\d+$/.test(path.basename(transactionDir))
  ) {
    throw new Error("Automatic script supply transaction pointer escaped its staging directory.");
  }
  if (typeof parsed.previousTransactionDir === "string") {
    const previousTransactionDir = path.resolve(parsed.previousTransactionDir);
    if (
      previousTransactionDir === transactionDir ||
      path.dirname(previousTransactionDir) !== path.dirname(path.resolve(pointerPath)) ||
      !/^transaction-\d{3}-\d+$/.test(path.basename(previousTransactionDir))
    ) {
      throw new Error("Automatic script supply previous transaction pointer is malformed.");
    }
  }
  return transactionDir;
}

async function regularSupplyEvidenceExists(filePath: string): Promise<boolean> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error(`Automatic script supply evidence is not a regular file: ${filePath}`);
    }
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function recoverSupplyChunkUnderGenerationLock(params: {
  clientId: ExclusiveBatchClientId;
  expectedCount: number;
  transactionDir: string;
  stagingPath: string;
  workbookPath: string;
  ledgerPath: string;
}): Promise<void> {
  const root = repoRoot();
  const webRoot = path.join(root, "apps", "web");
  const recoveryScript = path.join(webRoot, "scripts", "recover-exclusive-supply-transaction.ts");
  if (!existsSync(recoveryScript)) {
    throw new Error("Exclusive supply recovery script is missing from the release.");
  }
  const generationLock = path.join(webRoot, ".local", ".script-generation.lock");
  await mkdir(path.dirname(generationLock), { recursive: true });
  await runInherited(process.env.PARKOURFORGE_FLOCK_COMMAND?.trim() || "flock", [
    "-x",
    generationLock,
    process.execPath,
    "--conditions=react-server",
    "--import",
    "tsx",
    recoveryScript,
    `--client=${params.clientId}`,
    `--count=${params.expectedCount}`,
    `--transaction-dir=${params.transactionDir}`,
    `--stage=${params.stagingPath}`,
    `--workbook=${params.workbookPath}`,
    `--ledger=${params.ledgerPath}`,
    // cwd must be the web package: `--import tsx` resolves against the cwd's
    // node_modules, and the workspace only links tsx under apps/web. A repo-
    // root cwd boots fine on dev machines with hoisted stores but crashes on
    // release layouts (ERR_MODULE_NOT_FOUND: tsx).
  ], webRoot);
}

async function priorSupplyTransactionForSafeRetry(params: {
  stagingPath: string;
  markerPath: string;
  transactionPointerPath: string;
}): Promise<string | undefined> {
  if (
    await regularSupplyEvidenceExists(params.stagingPath) ||
    await regularSupplyEvidenceExists(params.markerPath)
  ) {
    throw new Error(
      "Automatic script supply has unresolved stage/marker evidence; refusing a new paid transaction.",
    );
  }
  const transactionDir = await supplyTransactionDirFromPointer(params.transactionPointerPath);
  if (!transactionDir) return undefined;
  await assertExclusiveSupplyProviderRetrySafe(transactionDir);
  return transactionDir;
}

async function workbookContainsRows(
  workbookPath: string,
  rows: readonly ExclusiveScriptRow[],
): Promise<boolean> {
  const workbookRows = await readExclusiveScriptWorkbook(workbookPath);
  const fingerprintsByNumber = new Map(
    workbookRows.map((row) => [row.number, exclusiveScriptFingerprint(row.script)]),
  );
  return rows.every((row) =>
    fingerprintsByNumber.get(row.number) === exclusiveScriptFingerprint(row.script),
  );
}

/** Fresh and recovered supply rows cross the same current-server authority as
 * historical inventory before a transaction is committed or a render
 * selection is built. Contract rebuild is local/no-spend; provenance must
 * still bind the exact current Sonnet/Luna routes and Vector endpoint origin. */
async function assessCurrentExclusiveSupplyRows(
  clientId: ExclusiveBatchClientId,
  rows: readonly ExclusiveScriptRow[],
  expectedCount: number,
): Promise<ExclusiveScriptRow[]> {
  const structuralIssues = validateExclusiveSupplyRows(clientId, rows, expectedCount);
  if (structuralIssues.length > 0) {
    throw new Error(
      `Script supply stage exists but is invalid; refusing render and provider retry: ${structuralIssues.join("; ")}`,
    );
  }
  const assessment = await assessCurrentExclusiveProductionInventory(clientId, rows);
  if (assessment.producible !== expectedCount || assessment.invalid > 0) {
    const currentIssues = assessment.rejected.flatMap((row) =>
      row.issues.map((issue) => `script #${row.number}: ${issue}`));
    throw new Error(
      "Script supply stage failed current no-spend production authority; " +
      `refusing render and provider retry: ${currentIssues.join("; ") ||
        `${assessment.producible}/${expectedCount} rows are producible`}`,
    );
  }
  return assessment.producibleRows;
}

async function validateCompletedSupplyMarker(params: {
  clientId: ExclusiveBatchClientId;
  expectedCount: number;
  transactionDir: string;
  stagingPath: string;
  markerPath: string;
  workbookPath: string;
  ledgerPath: string;
  rows: readonly ExclusiveScriptRow[];
}): Promise<void> {
  const marker = JSON.parse(await readExclusiveSupplyRegularFile(params.markerPath)) as unknown;
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
    throw new Error("Completed script supply marker is malformed.");
  }
  const record = marker as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const allowedKeys = new Set(["completedAt", "count", "fingerprints", "recovered"]);
  const expectedFingerprints = params.rows.map((row) => exclusiveScriptFingerprint(row.script));
  if (
    keys.some((key) => !allowedKeys.has(key)) ||
    keys.length < 3 ||
    typeof record.completedAt !== "string" || !Number.isFinite(Date.parse(record.completedAt)) ||
    record.count !== params.expectedCount ||
    !Array.isArray(record.fingerprints) ||
    JSON.stringify(record.fingerprints) !== JSON.stringify(expectedFingerprints) ||
    (record.recovered !== undefined && record.recovered !== true)
  ) {
    throw new Error("Completed script supply marker does not match its exact stage rows.");
  }

  const [receiptRaw, postManifestRaw, statusRaw, stageRaw] = await Promise.all([
    readExclusiveSupplyRegularFile(path.join(params.transactionDir, "supply-receipt.json")),
    readExclusiveSupplyRegularFile(path.join(params.transactionDir, "post.sha256")),
    readExclusiveSupplyRegularFile(path.join(params.transactionDir, "status")),
    readExclusiveSupplyRegularFile(params.stagingPath),
  ]);
  const receipt = parseExclusiveSupplyTransactionReceipt(receiptRaw);
  const [
    receiptStagePath,
    receiptWorkbookPath,
    receiptLedgerPath,
    requestedStagePath,
    requestedWorkbookPath,
    requestedLedgerPath,
  ] = await Promise.all([
    canonicalExclusiveSupplyFilePath(receipt.stage.path),
    canonicalExclusiveSupplyFilePath(receipt.workbook.path),
    canonicalExclusiveSupplyFilePath(receipt.ledger.path),
    canonicalExclusiveSupplyFilePath(params.stagingPath),
    canonicalExclusiveSupplyFilePath(params.workbookPath),
    canonicalExclusiveSupplyFilePath(params.ledgerPath),
  ]);
  if (
    receipt.companyId !== params.clientId ||
    receipt.count !== params.expectedCount ||
    receiptStagePath !== requestedStagePath ||
    receiptWorkbookPath !== requestedWorkbookPath ||
    receiptLedgerPath !== requestedLedgerPath ||
    exclusiveSupplySha256(stageRaw) !== receipt.stage.sha256 ||
    !isCommittedExclusiveSupplyStatus(statusRaw) ||
    postManifestRaw !==
      `${receipt.workbook.afterSha256}  ${path.resolve(receipt.workbook.path)}\n` +
      `${receipt.ledger.afterSha256}  ${path.resolve(receipt.ledger.path)}\n`
  ) {
    throw new Error("Completed script supply marker has no matching committed transaction evidence.");
  }
}

async function completedSupplyChunkRows(params: {
  clientId: ExclusiveBatchClientId;
  workbookPath: string;
  ledgerPath: string;
  stagingPath: string;
  markerPath: string;
  transactionPointerPath: string;
  expectedCount: number;
}): Promise<ExclusiveScriptRow[] | null> {
  if (!await regularSupplyEvidenceExists(params.stagingPath)) return null;
  const stagedRows = await readExclusiveScriptWorkbook(params.stagingPath);
  const rows = await assessCurrentExclusiveSupplyRows(
    params.clientId,
    stagedRows,
    params.expectedCount,
  );
  const transactionDir = await supplyTransactionDirFromPointer(params.transactionPointerPath);
  if (!transactionDir) {
    throw new Error(
      "Script supply stage has no transaction pointer; refusing ambiguous recovery and provider retry.",
    );
  }
  if (await regularSupplyEvidenceExists(params.markerPath)) {
    await validateCompletedSupplyMarker({
      clientId: params.clientId,
      expectedCount: params.expectedCount,
      transactionDir,
      stagingPath: params.stagingPath,
      markerPath: params.markerPath,
      workbookPath: params.workbookPath,
      ledgerPath: params.ledgerPath,
      rows,
    });
    if (!await workbookContainsRows(params.workbookPath, stagedRows)) {
      throw new Error("Completed script supply chunk is missing from the authoritative workbook.");
    }
    return rows;
  }
  await recoverSupplyChunkUnderGenerationLock({
    clientId: params.clientId,
    expectedCount: params.expectedCount,
    transactionDir,
    stagingPath: params.stagingPath,
    workbookPath: params.workbookPath,
    ledgerPath: params.ledgerPath,
  });
  if (!await workbookContainsRows(params.workbookPath, stagedRows)) {
    throw new Error("Recovered script supply chunk is missing from the authoritative workbook.");
  }
  if (!await regularSupplyEvidenceExists(params.markerPath)) {
    await writeJsonAtomic(params.markerPath, {
      completedAt: new Date().toISOString(),
      count: rows.length,
      recovered: true,
      fingerprints: rows.map((row) => exclusiveScriptFingerprint(row.script)),
    });
  }
  return rows;
}

function mergeSupplySelectionRows(params: {
  clientId: ExclusiveBatchClientId;
  initialRows: readonly ExclusiveScriptRow[];
  suppliedRows: readonly ExclusiveScriptRow[];
  expectedCount: number;
}): ReservedScriptRow[] {
  const byFingerprint = new Map<string, ReservedScriptRow>();
  const fingerprintByNumber = new Map<number, string>();
  for (const row of [...params.initialRows, ...params.suppliedRows]) {
    const reserved = reserveScriptRow(params.clientId, row);
    const existingFingerprint = fingerprintByNumber.get(reserved.number);
    if (existingFingerprint && existingFingerprint !== reserved.fingerprint) {
      throw new Error(`Script supply produced conflicting content for script #${reserved.number}.`);
    }
    fingerprintByNumber.set(reserved.number, reserved.fingerprint);
    byFingerprint.set(reserved.fingerprint, reserved);
  }
  const rows = [...byFingerprint.values()];
  if (rows.length !== params.expectedCount) {
    throw new Error(
      `Script supply completed with ${rows.length}/${params.expectedCount} reserved scripts; render was not started.`,
    );
  }
  return rows;
}

async function executeStoredBatchRender(run: StoredDapitalBatchRun): Promise<void> {
  await assertStoredRunSelectionBinding(run, { requireQualityContractDigest: true });
  const webRoot = path.join(repoRoot(), "apps", "web");
  const renderScriptPath = path.join(webRoot, "scripts", "cli-render-batch.ts");
  if (!existsSync(renderScriptPath)) {
    throw new Error(`Exclusive production CLI not found: ${renderScriptPath}`);
  }
  const commandParts = renderCliArgs({
    scriptPath: renderScriptPath,
    batch: run.params,
    selectionPath: run.paths.selectionPath,
    resultManifestPath: run.paths.resultManifestPath,
    limit: run.params.limit,
  });
  await runInherited(commandParts[0]!, commandParts.slice(1), webRoot);
}

/** Execution boundary for a fully-reserved batch. The scheduler never calls
 * the render CLI directly: current server paths, selection identity, and
 * Sonnet/Luna provider provenance are revalidated immediately before any
 * render-side provider can run. */
export async function runExclusiveBatchRender(runDirInput: string): Promise<void> {
  const runDir = path.resolve(runDirInput);
  const run = await readRunJson(runDir);
  if (run.supply || run.stage !== "rendering") {
    throw new Error("Exclusive render runner requires a non-supply rendering manifest.");
  }
  const expectedRunDir = path.resolve(batchRoot(run.params.clientId), run.runId);
  if (runDir !== expectedRunDir) {
    throw new Error("Exclusive render run directory does not match its server-owned manifest path.");
  }
  await executeStoredBatchRender(run);
}

/** Background-only entrypoint. It generates the exact shortage in small,
 * recoverable chunks, then converts the supply run into the normal reserved
 * render selection. A partial chunk never starts a shortened render batch. */
export async function runExclusiveBatchSupply(runDirInput: string): Promise<void> {
  const runDir = path.resolve(runDirInput);
  let run = await readRunJson(runDir);
  const supply = run.supply;
  if (!supply || (run.stage !== "supplying-scripts" && run.stage !== "rendering")) {
    throw new Error("Exclusive supply runner requires a script-supply run manifest.");
  }
  if (run.params.clientId !== "dapital" && run.params.clientId !== "cluely") {
    throw new Error(`Automatic script supply is not enabled for ${run.params.clientId}.`);
  }
  const expectedRunDir = path.resolve(batchRoot(run.params.clientId), run.runId);
  if (runDir !== expectedRunDir) {
    throw new Error("Exclusive supply run directory does not match its server-owned manifest path.");
  }
  await assertStoredRunSelectionBinding(run, { requireQualityContractDigest: true });
  const root = repoRoot();
  const webRoot = path.join(root, "apps", "web");
  const generatorPath = path.join(webRoot, "scripts", "generate-scripts.ts");
  const generationTransactionPath = path.join(root, "scripts", "run-script-generation-transaction.sh");
  if (!existsSync(generatorPath) || !existsSync(generationTransactionPath)) {
    throw new Error("Exclusive supply or render CLI is missing from the release.");
  }
  const ledgerPath = path.join(webRoot, ".local", "script-ledger.json");
  await mkdir(path.dirname(ledgerPath), { recursive: true });
  if (!existsSync(ledgerPath)) {
    await writeJsonAtomic(ledgerPath, { entries: [] });
  }
  if (run.stage === "supplying-scripts") {
    await mkdir(supply.stagingDir, { recursive: true });
    console.log(
      `[${new Date().toISOString()}] Supplying scripts: ${supply.shortage} required in chunks of ${supply.chunkSize}.`,
    );

    const suppliedRows: ExclusiveScriptRow[] = [];
    const chunks = planExclusiveSupplyChunks(supply.shortage);
    for (const [chunkIndex, chunkCount] of chunks.entries()) {
      const paths = supplyChunkPaths(supply, chunkIndex);
      let chunkRows = await completedSupplyChunkRows({
        clientId: run.params.clientId,
        workbookPath: run.params.xlsxPath,
        ledgerPath,
        ...paths,
        expectedCount: chunkCount,
      });
      if (!chunkRows) {
        const previousTransactionDir = await priorSupplyTransactionForSafeRetry(paths);
        const startNumber = supply.nextScriptNumber + suppliedRows.length;
        console.log(
          `[${new Date().toISOString()}] Supplying scripts: chunk ${chunkIndex + 1}/${chunks.length}, exactly ${chunkCount} scripts from #${startNumber}.`,
        );
        const transactionDir = path.join(
          supply.stagingDir,
          `transaction-${String(chunkIndex + 1).padStart(3, "0")}-${Date.now()}`,
        );
        await writeJsonAtomic(paths.transactionPointerPath, {
          version: 1,
          transactionDir,
          ...(previousTransactionDir ? { previousTransactionDir } : {}),
        });
        await runInherited(generationTransactionPath, [
          `--company=${run.params.clientId}`,
          `--count=${chunkCount}`,
          `--workbook=${run.params.xlsxPath}`,
          `--stage=${paths.stagingPath}`,
          `--transaction-dir=${transactionDir}`,
          `--ledger=${ledgerPath}`,
          `--node=${process.execPath}`,
        ], root);
        const stagedRows = await readExclusiveScriptWorkbook(paths.stagingPath);
        chunkRows = await assessCurrentExclusiveSupplyRows(
          run.params.clientId,
          stagedRows,
          chunkCount,
        );
        // Only the exact, current-authority stage may transition PENDING to a
        // committed transaction. Recovery itself remains under the flock.
        await recoverSupplyChunkUnderGenerationLock({
          clientId: run.params.clientId,
          expectedCount: chunkCount,
          transactionDir,
          stagingPath: paths.stagingPath,
          workbookPath: run.params.xlsxPath,
          ledgerPath,
        });
        if (!await workbookContainsRows(run.params.xlsxPath, stagedRows)) {
          throw new Error("Script supply CLI exited successfully without atomically appending its full chunk.");
        }
        await writeJsonAtomic(paths.markerPath, {
          completedAt: new Date().toISOString(),
          count: chunkRows.length,
          fingerprints: chunkRows.map((row) => exclusiveScriptFingerprint(row.script)),
        });
      } else {
        console.log(
          `[${new Date().toISOString()}] Supplying scripts: reusing completed chunk ${chunkIndex + 1}/${chunks.length}.`,
        );
      }
      suppliedRows.push(...chunkRows);
      run = {
        ...run,
        supply: {
          ...supply,
          completedCount: suppliedRows.length,
        },
      };
      await writeRunJson(runDir, run);
    }

    const initialRows = await readExclusiveScriptWorkbook(run.paths.selectionPath);
    const selected = mergeSupplySelectionRows({
      clientId: run.params.clientId,
      initialRows,
      suppliedRows,
      expectedCount: run.params.limit,
    });
    // Publish the full render selection under an immutable second name before
    // switching run.json. A crash before the manifest switch leaves the old
    // supplying manifest bound to its original selection; a retry can reuse
    // the committed chunk receipts without another provider call.
    const renderingSelectionPath = path.join(runDir, "selection.rendering.json");
    await writeJsonAtomic(renderingSelectionPath, selectionDocument({
      clientId: run.params.clientId,
      sourceWorkbook: run.params.xlsxPath,
      createdAt: run.createdAt,
      rows: selected,
    }));
    const suppliedAt = new Date().toISOString();
    run = {
      ...run,
      stage: "rendering",
      items: selected.map(batchItemFromRow),
      paths: {
        ...run.paths,
        selectionPath: renderingSelectionPath,
      },
      supply: {
        ...supply,
        completedCount: suppliedRows.length,
        completedAt: suppliedAt,
      },
    };
    await writeRunJson(runDir, run);
    console.log(
      `[${suppliedAt}] Script supply complete: reserved exactly ${selected.length}; starting render selection.`,
    );
  } else {
    console.log(`[${new Date().toISOString()}] Script supply already completed; resuming the exact render selection.`);
  }
  // Re-open the durable manifest after the two-phase selection transition so
  // the exact execution boundary enforces the same schema and provenance as
  // a restarted scheduler attempt.
  run = await readRunJson(runDir);
  await executeStoredBatchRender(run);
}

export async function startClientBatchRun(
  params: DapitalBatchParams,
  options: {
    requestKey?: string;
    inventoryAssessment?: ExclusiveCurrentInventoryAssessmentOptions;
  } = {},
): Promise<DapitalBatchRun> {
  // The API normalizer owns every execution location. Re-check at the library
  // boundary so a direct caller cannot persist a run that later resumes with
  // attacker-selected workbook, output, cover, or network locations.
  parseServerBoundBatchParams(params, `new ${params.clientId} batch request`);
  const root = repoRoot();
  const webRoot = path.join(root, "apps", "web");
  const scriptPath = path.join(webRoot, "scripts", "cli-render-batch.ts");
  if (!existsSync(scriptPath)) throw new Error(`Exclusive production CLI not found: ${scriptPath}`);
  if (!existsSync(params.xlsxPath)) {
    throw new Error(`${params.clientId} script workbook not found: ${params.xlsxPath}`);
  }
  if (params.coverImagePath && !existsSync(params.coverImagePath)) {
    throw new Error(`${params.clientId} cover image not found: ${params.coverImagePath}`);
  }

  // Validate every existing versioned run and scheduler record before the
  // selection lock creates any coordination files. A valid-JSON corruption
  // must never be converted into a new reservation or paid task.
  await readVpsSchedulerState();
  await listClientBatchRuns(params.clientId);

  return withSelectionLock(params.clientId, async () => {
    const existingRuns = await listClientBatchRuns(params.clientId);
    if (options.requestKey) {
      const existing = existingRuns
        .find((run) => run.requestKey === options.requestKey);
      if (existing) {
        if (existing.status === "completed" || existing.status === "failed" || existing.status === "cancelled") {
          return existing;
        }
        return reconcileSameKeyBatchOrphan(params.clientId, existing.runId);
      }
    }
    const activeSupply = existingRuns.find((run) =>
      run.stage === "supplying-scripts" &&
      (run.status === "queued" || run.status === "running" || run.status === "paused")
    );
    if (activeSupply) {
      if (activeSupply.requestKey === options.requestKey) return activeSupply;
      throw new Error(
        `${params.clientId} already has an active script-supply run owned by a different ` +
        "idempotency key; refusing to acknowledge an unpersisted key alias.",
      );
    }

    // Authentication is intentionally disabled for the operator UI right now,
    // so paid production still needs a server-owned blast radius. These caps
    // cannot be raised by the browser and remain configurable on the VPS.
    const rollingDayStart = Date.now() - 24 * 60 * 60 * 1000;
    const dailyRequestLimit = boundedProductionLimit(
      "EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT",
      DEFAULT_DAILY_REQUEST_LIMIT_PER_CLIENT,
      1,
      100_000,
    );
    const requestedInRollingDay = existingRuns
      .filter((run) => Date.parse(run.createdAt) >= rollingDayStart)
      .reduce((total, run) => total + run.params.limit, 0);
    if (requestedInRollingDay + params.limit > dailyRequestLimit) {
      throw new Error(
        `${params.clientId} rolling 24-hour production cap exceeded ` +
        `(${requestedInRollingDay}/${dailyRequestLimit} videos already requested).`,
      );
    }
    const activeRunLimit = boundedProductionLimit(
      "EXCLUSIVE_ACTIVE_RUN_LIMIT_PER_CLIENT",
      DEFAULT_ACTIVE_RUN_LIMIT_PER_CLIENT,
      1,
      20,
    );
    const activeRunCount = existingRuns.filter((run) =>
      run.status === "queued" || run.status === "running" || run.status === "paused").length;
    if (activeRunCount >= activeRunLimit) {
      throw new Error(
        `${params.clientId} already has ${activeRunCount} active production runs; ` +
        `the server limit is ${activeRunLimit}.`,
      );
    }

    const selection = await buildInventorySelection(params, options.inventoryAssessment);
    const shortage = Math.max(0, params.limit - selection.inventory.available);
    const canAutoSupply = params.clientId === "dapital" || params.clientId === "cluely";
    if (shortage > 0 && !canAutoSupply) {
      throw new ExclusiveBatchInventoryError(params.limit, selection.inventory);
    }
    if (shortage > 0 && !params.xlsxPath.toLowerCase().endsWith(".json")) {
      throw new Error("Automatic Dapital/Cluely script supply requires a JSON workbook.");
    }
    const selected = selection.availableRows.slice(0, Math.min(params.limit, selection.inventory.available));
    const items = selected.map(batchItemFromRow);
    const workbookRows = shortage > 0 ? await readExclusiveScriptWorkbook(params.xlsxPath) : [];
    const nextScriptNumber = Math.max(0, ...workbookRows.map((row) => row.number)) + 1;
    const effectiveParams: DapitalBatchParams = {
      ...params,
      start: items[0]?.number ?? nextScriptNumber,
      // Keep the requested total even while only the existing portion has
      // been reserved. The supply task must fill the exact remainder before
      // it is allowed to start rendering.
      limit: params.limit,
    };
    const createdAt = new Date().toISOString();
    const runId = `${params.clientId}-${createdAt.replace(/[-:]/g, "").slice(0, 15)}-${Math.random().toString(36).slice(2, 8)}`;
    const runDir = path.join(batchRoot(params.clientId), runId);
    const stagingRunDir = path.join(
      batchRoot(params.clientId),
      `.pending-${runId}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`,
    );
    await mkdir(params.outputDir, { recursive: true });
    const logPath = path.join(runDir, "batch.log");
    const exitCodePath = path.join(runDir, "exit-code.txt");
    const completedAtPath = path.join(runDir, "completed-at.txt");
    const selectionPath = path.join(runDir, "selection.json");
    const resultManifestPath = path.join(runDir, "results.json");
    const selectionDocumentValue = selectionDocument({
      clientId: params.clientId,
      sourceWorkbook: params.xlsxPath,
      createdAt,
      rows: selected,
    });

    const schedulerTaskId = `exclusive-${runId}`;
    const supply: ExclusiveBatchScriptSupply | undefined = shortage > 0
      ? {
          requestedCount: params.limit,
          availableAtStart: selected.length,
          shortage,
          chunkSize: SCRIPT_SUPPLY_CHUNK_SIZE,
          completedCount: 0,
          nextScriptNumber,
          stagingDir: path.join(runDir, "script-supply"),
        }
      : undefined;
    const paths: StoredDapitalBatchRun["paths"] = {
      runDir,
      logPath,
      exitCodePath,
      completedAtPath,
      selectionPath,
      resultManifestPath,
    };
    const schedulerTask = persistedSchedulerTaskForRun({
      runId,
      params: effectiveParams,
      paths,
      supply,
      items,
    });
    const log = initialBatchLog({
      runId,
      params: effectiveParams,
      paths,
      supply,
      items,
    }, schedulerTask, createdAt);
    const selectionRaw = JSON.stringify(selectionDocumentValue, null, 2);
    const workbookRaw = await readFile(params.xlsxPath);
    const run: StoredDapitalBatchRun = {
      version: 1,
      runId,
      createdAt,
      status: "queued",
      schedulerTaskId,
      requestKey: options.requestKey,
      stage: supply ? "supplying-scripts" : "rendering",
      supply,
      params: effectiveParams,
      inventoryAtStart: selection.inventory,
      items,
      paths,
      schedulerTask,
      preflightEvidence: {
        version: 1,
        selectionSha256: sha256(selectionRaw),
        workbookSha256: sha256(workbookRaw),
        logSha256: sha256(log),
      },
      logTail: "",
      outputs: [],
    };
    await publishInitialRunDirectory({
      stagingRunDir,
      runDir,
      run,
      selection: selectionDocumentValue,
      log,
    });
    let enqueued: Awaited<ReturnType<typeof enqueueVpsSchedulerTask>>;
    try {
      enqueued = await enqueueVpsSchedulerTask(schedulerTask);
    } catch (error) {
      // Submission may have become durable before the response was lost.
      // Keep the exact preflight manifest untouched so a same-key retry can
      // observe the scheduler or perform the evidence-gated orphan recovery.
      throw error;
    }
    if (!enqueued.created && enqueued.task.id !== schedulerTaskId) {
      const existing = (await listClientBatchRuns(params.clientId))
        .find((candidate) => candidate.schedulerTaskId === enqueued.task.id);
      if (existing && existing.requestKey === options.requestKey) return existing;
      throw new Error(
        existing
          ? `${params.clientId} scheduler task is owned by a different idempotency key; ` +
            "refusing to acknowledge an unpersisted key alias."
          : `An exclusive supply task is already active for ${params.clientId}.`,
      );
    }
    return readClientBatchRun(params.clientId, runId);
  });
}

export async function startDapitalBatchRun(params: DapitalBatchParams): Promise<DapitalBatchRun> {
  return startClientBatchRun({ ...params, clientId: "dapital" });
}

if (isDirectExecution(import.meta.url)) {
  const supplyRunDir = process.argv.slice(2)
    .find((argument) => argument.startsWith("--run-supply="))
    ?.slice("--run-supply=".length);
  const batchRunDir = process.argv.slice(2)
    .find((argument) => argument.startsWith("--run-batch="))
    ?.slice("--run-batch=".length);
  const execution = supplyRunDir && !batchRunDir
    ? runExclusiveBatchSupply(supplyRunDir)
    : batchRunDir && !supplyRunDir
      ? runExclusiveBatchRender(batchRunDir)
      : supplyRunDir || batchRunDir
        ? Promise.reject(new Error("Exclusive batch runner requires exactly one run mode."))
        : undefined;
  if (execution) {
    execution.catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
  }
}
