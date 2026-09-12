import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { resolveOpenAIBaseUrl } from "@/lib/_node/openaiConfig";
import { resolveOpenAIUsageBudgetConfig } from "@/lib/_node/openaiUsageBudgetConfig";
import { parseStructuredJsonText } from "@/lib/structuredOutput";

function defaultStructuredModel(): string {
  return process.env.OPENAI_STRUCTURED_MODEL ?? "gpt-4.1-mini";
}

function defaultTextModel(): string {
  return process.env.OPENAI_SCRIPT_MODEL ??
    process.env.OPENAI_STRUCTURED_MODEL ??
    "gpt-4.1";
}

function defaultImageModel(): string {
  return process.env.OPENAI_IMAGE_GENERATION_MODEL ?? "gpt-image-2";
}

function defaultImageEditModel(): string {
  return process.env.OPENAI_IMAGE_EDIT_MODEL ?? defaultImageModel();
}

function fallbackImageModel(): string {
  return process.env.OPENAI_IMAGE_GENERATION_FALLBACK_MODEL ?? defaultImageModel();
}

function defaultBrollModel(): string {
  return process.env.OPENAI_BROLL_MODEL ?? "gpt-5.5";
}
type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";
const REASONING_EFFORTS = new Set<string>([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
]);
const DEFAULT_BROLL_REASONING_EFFORT = parseReasoningEffort(
  process.env.OPENAI_BROLL_REASONING_EFFORT ?? process.env.OPENAI_BROLL_MODE,
) ?? "none";

type InputTextPart = {
  type: "input_text";
  text: string;
};

type InputImagePart = {
  type: "input_image";
  image_url: string;
};

type InputPart = InputTextPart | InputImagePart;

type ResponseOutput = {
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
};

type StructuredOutputOptions = {
  prompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
  imageInputs?: Array<{
    label: string;
    dataUrl: string;
  }>;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  /** Bound transport retries when the caller already owns a paid-attempt
   * budget. The default preserves existing behavior for other features. */
  requestAttempts?: number;
  /** Optionally shorten (never extend) the configured end-to-end response
   * deadline. The deadline remains armed through complete body consumption. */
  timeoutMs?: number;
};

type TextOutputOptions = {
  prompt: string;
  system?: string;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  timeoutMs?: number;
};

type VisionFrameInput = {
  frameId: string;
  timestampSec: number;
  dataUrl: string;
};

type VisionStructuredOutputOptions = Omit<StructuredOutputOptions, "imageInputs"> & {
  frames: VisionFrameInput[];
};

type ImageGenerationResponse = {
  data?: Array<{
    b64_json?: string;
  }>;
};

type OpenAIImageSize = "1024x1024" | "1536x1024" | "1024x1536" | "auto";
type OpenAIImageQuality = "low" | "medium" | "high" | "auto";

type ImageGenerationOptions = {
  size?: OpenAIImageSize;
  quality?: OpenAIImageQuality;
  timeoutMs?: number;
  /** Optional caller-owned cancellation. The provider timeout remains armed;
   * either boundary aborts the same transport instead of leaving a detached
   * paid request running after the caller has moved on. */
  signal?: AbortSignal;
  /** A contract-owned paid attempt must never be multiplied by transport
   * retries or an automatic second model. Legacy callers retain fallback. */
  requestAttempts?: number;
  allowModelFallback?: boolean;
};

export type ImageReferenceInput = {
  bytes: Buffer;
  mimeType: string;
  filename?: string;
};

const MAX_IMAGE_EDIT_REFERENCES = 16;

const GENERATED_DIR =
  process.env.GENERATED_DIR?.trim() ||
  path.join(/*turbopackIgnore: true*/ os.homedir(), "Movies", "InterviewPeterTool");
const OPENAI_USAGE_DIR = path.join(/*turbopackIgnore: true*/ GENERATED_DIR, "history");
const OPENAI_USAGE_LOG_PATH = path.join(
  /*turbopackIgnore: true*/ OPENAI_USAGE_DIR,
  "openai-usage.log",
);
const OPENAI_USAGE_GUARD_PATH = path.join(
  /*turbopackIgnore: true*/ OPENAI_USAGE_DIR,
  "openai-usage-guard.json",
);
const PROVIDER_UNAVAILABLE_COOLDOWN_MS = Math.max(
  30_000,
  Number(process.env.OPENAI_PROVIDER_UNAVAILABLE_COOLDOWN_MS ?? 10 * 60_000) || 10 * 60_000,
);
const RESPONSES_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.OPENAI_RESPONSES_TIMEOUT_MS ?? 90_000) || 90_000,
);
const BROLL_RESPONSES_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.OPENAI_BROLL_RESPONSE_TIMEOUT_MS ?? 45_000) || 45_000,
);
const IMAGE_GENERATION_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.OPENAI_IMAGE_GENERATION_TIMEOUT_MS ?? 150_000) || 150_000,
);
const IMAGE_EDIT_TIMEOUT_MS = Math.max(
  10_000,
  Number(
    process.env.OPENAI_HOOK_THUMBNAIL_EDIT_TIMEOUT_MS ??
      process.env.OPENAI_IMAGE_EDIT_TIMEOUT_MS ??
      75_000,
  ) || 75_000,
);

type UsageCounterKind = "responses" | "images";

type UsageGuardState = {
  date: string;
  responses: number;
  images: number;
};

type ProviderUnavailableRecord = {
  until: number;
  reason: string;
};

const unavailableProviderModels = new Map<string, ProviderUnavailableRecord>();
let unavailableCredentials: ProviderUnavailableRecord | null = null;
let providerEnvLoadPromise: Promise<void> | null = null;

async function ensureProviderEnvLoaded(): Promise<void> {
  providerEnvLoadPromise ??= loadEnvFiles();
  await providerEnvLoadPromise;
}

function openAIApiBase(): string {
  return resolveOpenAIBaseUrl();
}

function usageDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function isUsageDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

async function readUsageGuardState(): Promise<UsageGuardState> {
  const today = usageDateKey();
  let raw: string;
  try {
    raw = await readFile(OPENAI_USAGE_GUARD_PATH, "utf8");
  } catch (error) {
    if (fileErrorCode(error) === "ENOENT") {
      return { date: today, responses: 0, images: 0 };
    }
    throw new Error(
      `Cannot read the OpenAI usage-budget state; refusing API calls: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("OpenAI usage-budget state is malformed; refusing API calls.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("OpenAI usage-budget state is malformed; refusing API calls.");
  }
  const candidate = parsed as Partial<UsageGuardState>;
  if (
    typeof candidate.date !== "string" ||
    !isUsageDateKey(candidate.date) ||
    !Number.isSafeInteger(candidate.responses) || Number(candidate.responses) < 0 ||
    !Number.isSafeInteger(candidate.images) || Number(candidate.images) < 0
  ) {
    throw new Error("OpenAI usage-budget state has invalid counters; refusing API calls.");
  }
  if (candidate.date > today) {
    throw new Error("OpenAI usage-budget state is dated in the future; refusing API calls.");
  }
  if (candidate.date < today) {
    return { date: today, responses: 0, images: 0 };
  }
  return {
    date: today,
    responses: candidate.responses as number,
    images: candidate.images as number,
  };
}

function fileErrorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function usageLockOwnerMarkerPath(lockDir: string, ownerToken: string): string {
  return path.join(lockDir, `.owner-${ownerToken}`);
}

type UsageLockSnapshot = {
  device: number;
  inode: number;
  modifiedAtMs: number;
};

type UsageLockOwner = {
  version: 1;
  token: string;
  pid: number;
  hostname: string;
  createdAt: string;
  bootId?: string;
  processStartTicks?: string;
};

type LegacyUsageLockOwner = {
  pid: number;
  createdAt: string;
};

type ParsedUsageLockOwner =
  | { format: "v1"; owner: UsageLockOwner }
  | { format: "legacy"; owner: LegacyUsageLockOwner };

async function usageLockSnapshot(lockDir: string): Promise<UsageLockSnapshot> {
  const info = await stat(lockDir);
  return { device: info.dev, inode: info.ino, modifiedAtMs: info.mtimeMs };
}

function parseProcStartTicks(raw: string, expectedPid: number): string {
  // `/proc/<pid>/stat` field 2 is parenthesized and may contain spaces or
  // parentheses. Start at the final `)`; starttime is field 22 (suffix index
  // 19 when field 3 begins the suffix).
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

async function currentUsageLockOwner(token: string): Promise<UsageLockOwner> {
  const owner: UsageLockOwner = {
    version: 1,
    token,
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: new Date().toISOString(),
  };
  if (process.platform === "linux") {
    owner.bootId = await linuxBootId();
    owner.processStartTicks = await linuxProcessStartTicks(process.pid);
  }
  return owner;
}

function parseUsageLockOwner(raw: string): ParsedUsageLockOwner {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error("OpenAI usage-budget lock owner receipt is not valid JSON.", { cause: error });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("OpenAI usage-budget lock owner receipt is not an object.");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  // Migration-only compatibility for the exact receipt written by the prior
  // lock implementation. It has no host/start-time identity, so it is never
  // enough to prove a live PID belongs to the original process; takeover is
  // allowed only when that PID is definitively absent (ESRCH).
  if (
    keys.length === 2 &&
    keys.includes("pid") &&
    keys.includes("createdAt")
  ) {
    if (
      !Number.isInteger(record.pid) ||
      (record.pid as number) < 1 ||
      typeof record.createdAt !== "string" ||
      !Number.isFinite(Date.parse(record.createdAt))
    ) {
      throw new Error("OpenAI usage-budget legacy lock owner receipt is malformed.");
    }
    return {
      format: "legacy",
      owner: record as LegacyUsageLockOwner,
    };
  }
  const allowedKeys = new Set([
    "version",
    "token",
    "pid",
    "hostname",
    "createdAt",
    "bootId",
    "processStartTicks",
  ]);
  if (keys.some((key) => !allowedKeys.has(key))) {
    throw new Error("OpenAI usage-budget lock owner receipt contains unsupported fields.");
  }
  if (
    record.version !== 1 ||
    typeof record.token !== "string" ||
    !/^[a-z0-9-]{1,200}$/i.test(record.token) ||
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
    throw new Error("OpenAI usage-budget lock owner receipt is malformed.");
  }
  return { format: "v1", owner: record as UsageLockOwner };
}

async function readUsageLockOwner(lockDir: string): Promise<ParsedUsageLockOwner> {
  const entries = await readdir(lockDir, { withFileTypes: true });
  const owners = entries.filter((entry) => entry.name.startsWith(".owner-"));
  if (entries.length !== 1 || owners.length !== 1 || !owners[0]?.isFile()) {
    throw new Error("OpenAI usage-budget lock has no unique regular owner receipt.");
  }
  const marker = owners[0];
  const token = marker.name.slice(".owner-".length);
  if (!/^[a-z0-9-]{1,200}$/i.test(token)) {
    throw new Error("OpenAI usage-budget lock owner receipt filename is malformed.");
  }
  const parsed = parseUsageLockOwner(await readFile(path.join(lockDir, marker.name), "utf8"));
  if (parsed.format === "v1" && parsed.owner.token !== token) {
    throw new Error("OpenAI usage-budget lock owner token does not match its receipt filename.");
  }
  return parsed;
}

function conservativelyCheckPidIsActive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (fileErrorCode(error) === "ESRCH") return false;
    if (fileErrorCode(error) === "EPERM") return true;
    throw new Error("Could not verify the OpenAI usage-budget lock owner's process.", {
      cause: error,
    });
  }
}

async function usageLockOwnerIsActive(parsed: ParsedUsageLockOwner): Promise<boolean> {
  if (parsed.format === "legacy") {
    return conservativelyCheckPidIsActive(parsed.owner.pid);
  }
  const { owner } = parsed;
  if (owner.hostname !== os.hostname()) {
    throw new Error("OpenAI usage-budget lock belongs to another host; stale takeover is unsafe.");
  }
  if (process.platform === "linux") {
    if (!owner.bootId || !owner.processStartTicks) {
      throw new Error("OpenAI usage-budget lock has no exact Linux process identity.");
    }
    const currentBootId = await linuxBootId();
    if (currentBootId !== owner.bootId) return false;
    try {
      return await linuxProcessStartTicks(owner.pid) === owner.processStartTicks;
    } catch (error) {
      if (fileErrorCode(error) === "ENOENT") return false;
      throw new Error("Could not verify the OpenAI usage-budget lock owner's process identity.", {
        cause: error,
      });
    }
  }

  // On hosts without portable process start-time identity, PID reuse can only
  // cause a safe false-live lock. An absent PID is still definitive proof that
  // the recorded owner is no longer active.
  return conservativelyCheckPidIsActive(owner.pid);
}

/** Serialize create, stale takeover, and release. The arbitration guard is
 * deliberately not auto-stolen: a crash here fails closed and requires
 * operator cleanup instead of allowing a second API-spend writer. */
async function acquireUsageLockArbitration(
  lockDir: string,
  retries = 100,
): Promise<(() => Promise<void>) | null> {
  const guardDir = `${lockDir}.takeover`;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await mkdir(guardDir);
      const owned = await usageLockSnapshot(guardDir);
      return async () => {
        const current = await usageLockSnapshot(guardDir).catch(() => null);
        if (current?.device === owned.device && current.inode === owned.inode) {
          await rm(guardDir, { recursive: true, force: true });
        }
      };
    } catch (error) {
      if (fileErrorCode(error) !== "EEXIST") throw error;
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return null;
}

async function releaseOwnedUsageLock(lockDir: string, ownerToken: string): Promise<void> {
  try {
    await unlink(usageLockOwnerMarkerPath(lockDir, ownerToken));
  } catch (error) {
    if (fileErrorCode(error) === "ENOENT") return;
    throw error;
  }
  await rmdir(lockDir).catch((error: unknown) => {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(fileErrorCode(error) ?? "")) {
      throw error;
    }
  });
}

/** Release only the directory generation owned by `ownerToken`.
 *
 * A stale-lock waiter may atomically rename the old directory and create a
 * fresh directory at the same path before the old owner reaches `finally`.
 * The token-specific marker makes the old owner's unlink harmless in that
 * ABA case, while non-recursive rmdir refuses to remove the new owner's
 * non-empty directory.
 */
export async function releaseOpenAIUsageBudgetLock(
  lockDir: string,
  ownerToken: string,
): Promise<void> {
  const releaseArbitration = await acquireUsageLockArbitration(lockDir);
  if (!releaseArbitration) {
    throw new Error("Timed out arbitrating OpenAI usage-budget lock release.");
  }
  try {
    await releaseOwnedUsageLock(lockDir, ownerToken);
  } finally {
    await releaseArbitration();
  }
}

export async function claimOpenAIUsageBudget(kind: UsageCounterKind, model: string): Promise<void> {
  const budget = resolveOpenAIUsageBudgetConfig()[kind];
  const { envName, limit } = budget;
  if (budget.unlimited) return;

  await mkdir(OPENAI_USAGE_DIR, { recursive: true });
  const lockDir = `${OPENAI_USAGE_GUARD_PATH}.lock`;
  const ownerToken = `${process.pid}-${Date.now()}-${randomUUID()}`;
  const ownerReceipt = JSON.stringify(await currentUsageLockOwner(ownerToken));
  let locked = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const releaseArbitration = await acquireUsageLockArbitration(lockDir, 20);
    if (!releaseArbitration) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      continue;
    }
    try {
      let existing = await usageLockSnapshot(lockDir).catch((error: unknown) => {
        if (fileErrorCode(error) === "ENOENT") return null;
        throw error;
      });
      if (existing && Date.now() - existing.modifiedAtMs > 60_000) {
        // Age is only a signal to check liveness, never authority to steal.
        // Slow disk or a paused event loop can make a live owner's directory
        // appear stale; overlap here could allow two paid API attempts beyond
        // the configured budget.
        const owner = await readUsageLockOwner(lockDir);
        if (!(await usageLockOwnerIsActive(owner))) {
          const stalePath = `${lockDir}.stale.${ownerToken}.${attempt}`;
          await rename(lockDir, stalePath);
          const moved = await usageLockSnapshot(stalePath);
          if (moved.device !== existing.device || moved.inode !== existing.inode) {
            await rename(stalePath, lockDir).catch(() => undefined);
            throw new Error("OpenAI usage-budget lock changed during stale takeover.");
          }
          await rm(stalePath, { recursive: true, force: true });
          existing = null;
        }
      }
      if (!existing) {
        await mkdir(lockDir);
        try {
          await writeFile(
            usageLockOwnerMarkerPath(lockDir, ownerToken),
            ownerReceipt,
            { encoding: "utf8", mode: 0o600, flag: "wx" },
          );
        } catch (error) {
          await rm(lockDir, { recursive: true, force: true });
          throw error;
        }
        locked = true;
      }
    } finally {
      await releaseArbitration();
    }
    if (locked) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!locked) {
    throw new Error(`Timed out acquiring the OpenAI usage-budget lock before calling ${model}.`);
  }
  try {
    const state = await readUsageGuardState();
    // Refuse WITHOUT incrementing: a blocked claim makes no API call, and
    // counting it would permanently inflate the day's tally (each subsequent
    // render attempt pushed the counter further past the limit).
    if (state[kind] >= limit) {
      throw new Error(
        `OpenAI daily ${kind} limit reached (${state[kind]}/${limit}) before calling ${model}. ` +
          `Raise ${envName} only after checking spend.`,
      );
    }
    const next = { ...state, [kind]: state[kind] + 1 };
    const tempPath = `${OPENAI_USAGE_GUARD_PATH}.${process.pid}.${randomUUID()}.tmp`;
    let tempHandle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      // This counter is authority to permit the next paid request. Sync the
      // private temp file and the parent directory around the atomic rename so
      // a power loss cannot forget a claim that was already allowed through.
      tempHandle = await open(tempPath, "wx", 0o600);
      await tempHandle.writeFile(JSON.stringify(next, null, 2), "utf8");
      await tempHandle.sync();
      await tempHandle.close();
      tempHandle = undefined;
      await rename(tempPath, OPENAI_USAGE_GUARD_PATH);
      const parentHandle = await open(OPENAI_USAGE_DIR, "r");
      try {
        await parentHandle.sync();
      } finally {
        await parentHandle.close();
      }
    } finally {
      await tempHandle?.close().catch(() => undefined);
      await rm(tempPath, { force: true }).catch(() => {});
    }
  } finally {
    await releaseOpenAIUsageBudgetLock(lockDir, ownerToken).catch(() => {});
  }
}

async function recordOpenAIUsage(entry: {
  kind: "responses" | "image";
  model: string;
  status: "ok" | "error";
  schemaName?: string;
  usage?: ResponseOutput["usage"];
  note?: string;
}): Promise<void> {
  try {
    await mkdir(OPENAI_USAGE_DIR, { recursive: true });
    await appendFile(
      OPENAI_USAGE_LOG_PATH,
      `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`,
    );
  } catch {
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || /\babort(ed)?\b/i.test(error.message))
  );
}

function positiveTimeoutMs(value: number, operation: string): number {
  if (!Number.isFinite(value) || value <= 0 || value > 2_147_483_647) {
    throw new RangeError(
      `OpenAI ${operation} timeoutMs must be a positive finite number no greater than 2147483647.`,
    );
  }
  return Math.max(1, Math.floor(value));
}

function responseTimeoutForSchema(schemaName: string): number {
  return /\bbroll\b|hook_thumbnail|thumbnail_review|candidate_choice/i.test(schemaName)
    ? BROLL_RESPONSES_TIMEOUT_MS
    : RESPONSES_TIMEOUT_MS;
}

function sanitizeProviderError(body: string): string {
  return body
    .replace(/sk-[A-Za-z0-9_-]+/g, "sk-***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 260);
}

export function isOpenAICredentialFailure(status: number, body: string): boolean {
  return (
    (status === 401 || status === 403) &&
    /\b(incorrect api key|invalid_api_key|invalid api key|invalid token|unauthorized)\b/i.test(body)
  ) || (
    status === 429 &&
    /\b(?:used\s+)?invalid tokens?\b.{0,80}\b(?:multiple times|wait|cooldown)\b/i.test(body)
  );
}

function isProviderUnavailableFailure(status: number, body: string): boolean {
  return (
    isOpenAICredentialFailure(status, body) ||
    /\bno available channel for model\b/i.test(body)
  );
}

/** Circuit breaker for a degraded image relay: when several image generations
 * time out back-to-back, the relay is effectively down. Stop paying 30-60s per
 * beat waiting for it — trip the same skip-cooldown so the rest of the batch
 * falls straight back to library b-roll, and auto-recover after the window. */
const IMAGE_TIMEOUT_TRIP_THRESHOLD = 2;
const IMAGE_TIMEOUT_COOLDOWN_MS = 3 * 60_000;
let consecutiveImageTimeouts = 0;

function noteImageTimeout(model: string): void {
  consecutiveImageTimeouts += 1;
  if (consecutiveImageTimeouts >= IMAGE_TIMEOUT_TRIP_THRESHOLD) {
    unavailableProviderModels.set(providerUnavailableKey("images", model), {
      until: Date.now() + IMAGE_TIMEOUT_COOLDOWN_MS,
      reason: `${consecutiveImageTimeouts} consecutive image-gen timeouts`,
    });
    console.warn(
      `[openai] image relay degraded (${consecutiveImageTimeouts} timeouts on ${model}); skipping AI images for ${Math.round(IMAGE_TIMEOUT_COOLDOWN_MS / 1000)}s, using library b-roll`,
    );
  }
}

function noteImageSuccess(): void {
  consecutiveImageTimeouts = 0;
}

/** Relay upstream is momentarily overloaded (not out of quota) — transient,
 * recovers on its own. Distinct from provider-unavailable so it does NOT
 * trigger the long skip-cooldown; the caller just falls back for this beat. */
function isUpstreamSaturation(status: number, body: string): boolean {
  return (
    (status === 429 || status >= 500) &&
    /上游负载已饱和|upstream.{0,20}saturat|group.{0,20}(load|saturat)|负载已饱和|please try again later/i.test(body)
  );
}

function providerUnavailableKey(kind: UsageCounterKind, model: string): string {
  return `${kind}:${model}`;
}

function rememberProviderUnavailable(
  kind: UsageCounterKind,
  model: string,
  status: number,
  body: string,
): void {
  if (!isProviderUnavailableFailure(status, body)) {
    return;
  }

  const reason = sanitizeProviderError(body) || `HTTP ${status}`;
  const record = {
    until: Date.now() + PROVIDER_UNAVAILABLE_COOLDOWN_MS,
    reason,
  };

  if (isOpenAICredentialFailure(status, body)) {
    const wasAvailable =
      !unavailableCredentials || unavailableCredentials.until <= Date.now();
    unavailableCredentials = record;
    if (wasAvailable) {
      console.warn(
        `[openai] Credentials unavailable; skipping OpenAI calls for ${Math.round(PROVIDER_UNAVAILABLE_COOLDOWN_MS / 1000)}s: ${reason}`,
      );
    }
    return;
  }

  const key = providerUnavailableKey(kind, model);
  const previous = unavailableProviderModels.get(key);
  unavailableProviderModels.set(key, record);
  if (!previous || previous.until <= Date.now()) {
    console.warn(
      `[openai] ${kind} model ${model} unavailable; skipping retries for ${Math.round(PROVIDER_UNAVAILABLE_COOLDOWN_MS / 1000)}s: ${reason}`,
    );
  }
}

function assertProviderAvailable(kind: UsageCounterKind, model: string): void {
  const now = Date.now();
  if (unavailableCredentials) {
    if (unavailableCredentials.until > now) {
      throw new Error(
        `OpenAI credentials unavailable; skipping ${kind} call to ${model}: ${unavailableCredentials.reason}`,
      );
    }
    unavailableCredentials = null;
  }

  const key = providerUnavailableKey(kind, model);
  const record = unavailableProviderModels.get(key);
  if (!record) {
    return;
  }
  if (record.until <= now) {
    unavailableProviderModels.delete(key);
    return;
  }

  throw new Error(
    `OpenAI ${kind} model ${model} unavailable; skipping call: ${record.reason}`,
  );
}

function parseReasoningEffort(value: string | undefined): ReasoningEffort | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "minimal" || normalized === "instant") {
    return "none";
  }
  if (!normalized || !REASONING_EFFORTS.has(normalized)) {
    return null;
  }
  return normalized as ReasoningEffort;
}

function supportsReasoning(model: string): boolean {
  return /^(gpt-5|o\d|o-|o[1-9])/.test(model);
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 4,
  beforeAttempt?: () => Promise<void>,
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    // The daily guard counts actual outbound request attempts, not logical
    // helper invocations. This keeps transport retries and model fallbacks
    // inside the same production spend ceiling.
    await beforeAttempt?.();
    try {
      const response = await fetch(url, init);
      if (!response.ok && isRetryableStatus(response.status) && attempt < attempts) {
        const body = await response.clone().text().catch(() => "");
        if (isProviderUnavailableFailure(response.status, body)) {
          return response;
        }
        // Relay upstream saturation (429 "上游负载已饱和"): a slow retry-storm
        // here stalls the /api/generate request until the render batch aborts
        // it. Give it ONE short retry then bail to the caller's fallback
        // (library b-roll) so the batch keeps moving — no 10-min cooldown.
        if (isUpstreamSaturation(response.status, body)) {
          if (attempt >= 2) {
            return response;
          }
          await sleep(600);
          continue;
        }
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (isAbortError(error) || attempt >= attempts) {
        break;
      }
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

let apiKeyRotationCursor = 0;

/** Relay API keys. OPENAI_API_KEYS (comma-separated) enables a round-robin
 * pool — each call takes the next key, so retries naturally land on a
 * different relay token (and often a different upstream routing group),
 * which sidesteps a single sticky degraded upstream. Falls back to the
 * single OPENAI_API_KEY / VECTORENGINE_API_KEY. */
function getOpenAIApiKey(): string {
  const pool = (process.env.OPENAI_API_KEYS ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  if (pool.length > 0) {
    const apiKey = pool[apiKeyRotationCursor % pool.length]!;
    apiKeyRotationCursor = (apiKeyRotationCursor + 1) % pool.length;
    return apiKey;
  }
  const apiKey = process.env.OPENAI_API_KEY?.trim() || process.env.VECTORENGINE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY or VECTORENGINE_API_KEY in environment.");
  }

  return apiKey;
}

function extractOutputText(payload: ResponseOutput): string {
  const texts =
    payload.output
      ?.flatMap((item) => item.content ?? [])
      .filter(
        (part) => part.type === "output_text" && typeof part.text === "string",
      )
      .map((part) => part.text ?? "") ?? [];

  return texts.join("").trim();
}

export async function openaiStructuredOutput<T>({
  prompt,
  schemaName,
  schema,
  imageInputs = [],
  model,
  maxOutputTokens = 1600,
  temperature = 0.2,
  reasoningEffort,
  requestAttempts = 4,
  timeoutMs: requestedTimeoutMs,
}: StructuredOutputOptions): Promise<T> {
  await ensureProviderEnvLoaded();
  model ??= defaultStructuredModel();
  assertProviderAvailable("responses", model);
  const content: InputPart[] = [{ type: "input_text", text: prompt }];
  for (const image of imageInputs) {
    content.push({ type: "input_text", text: image.label });
    content.push({ type: "input_image", image_url: image.dataUrl });
  }

  const configuredTimeoutMs = responseTimeoutForSchema(schemaName);
  const timeoutMs = requestedTimeoutMs === undefined
    ? configuredTimeoutMs
    : Math.max(1, Math.min(configuredTimeoutMs, Math.floor(requestedTimeoutMs)));
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      // A gateway may ignore AbortSignal after returning response headers.
      // Reject independently so both fetch and complete body consumption have
      // a real wall-clock boundary on every supported Node runtime.
      reject(new DOMException("OpenAI response deadline exceeded", "AbortError"));
    }, timeoutMs);
  });
  let payload: ResponseOutput;
  try {
    const request = (async (): Promise<ResponseOutput> => {
      const response = await fetchWithRetry(`${openAIApiBase()}/responses`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${getOpenAIApiKey()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          input: [
            {
              role: "user",
              content,
            },
          ],
          max_output_tokens: maxOutputTokens,
          temperature,
          ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
          text: {
            format: {
              type: "json_schema",
              name: schemaName,
              strict: true,
              schema,
            },
          },
        }),
      }, Math.max(1, Math.min(4, Math.floor(requestAttempts))), () =>
        claimOpenAIUsageBudget("responses", model));

      if (!response.ok) {
        const body = await response.text();
        rememberProviderUnavailable("responses", model, response.status, body);
        await recordOpenAIUsage({
          kind: "responses",
          model,
          status: "error",
          schemaName,
          note: body.slice(0, 500),
        });
        throw new Error(`OpenAI Responses API failed (${response.status}): ${body}`);
      }

      // fetch() resolves once headers arrive. Keep the independent deadline
      // armed while the JSON body is consumed so a stalled gateway cannot
      // leave a paid scheduler unit hanging indefinitely after a 200 response.
      return (await response.json()) as ResponseOutput;
    })();
    payload = await Promise.race([request, deadline]);
  } catch (error) {
    if (isAbortError(error)) {
      throw new Error(
        `OpenAI Responses API timed out after ${Math.round(timeoutMs / 1000)}s using ${model} for ${schemaName}.`,
      );
    }
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  const text = extractOutputText(payload);
  if (!text) {
    await recordOpenAIUsage({
      kind: "responses",
      model,
      status: "error",
      schemaName,
      usage: payload.usage,
      note: "Responses API returned no structured text output.",
    });
    throw new Error("OpenAI Responses API returned no structured text output.");
  }
  let parsed: T;
  try {
    parsed = parseStructuredJsonText<T>(text);
  } catch (error) {
    await recordOpenAIUsage({
      kind: "responses",
      model,
      status: "error",
      schemaName,
      usage: payload.usage,
      note: `Structured output JSON parse failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
    });
    throw error;
  }
  await recordOpenAIUsage({
    kind: "responses",
    model,
    status: "ok",
    schemaName,
    usage: payload.usage,
    note: /^```json[\t ]*\r?\n/i.test(text)
      ? "Accepted exact json-fence compatibility response."
      : undefined,
  });
  return parsed;
}

export async function openaiBrollStructuredOutput<T>(
  options: Omit<StructuredOutputOptions, "model" | "reasoningEffort"> & {
    model?: string;
    reasoningEffort?: ReasoningEffort;
  },
): Promise<T> {
  await ensureProviderEnvLoaded();
  const model = options.model ?? defaultBrollModel();
  return openaiStructuredOutput<T>({
    ...options,
    model,
    reasoningEffort: supportsReasoning(model)
      ? options.reasoningEffort ?? DEFAULT_BROLL_REASONING_EFFORT
      : undefined,
  });
}

export async function openaiText({
  prompt,
  system,
  model,
  maxOutputTokens = 3000,
  temperature = 0.7,
  timeoutMs = RESPONSES_TIMEOUT_MS,
}: TextOutputOptions): Promise<string> {
  await ensureProviderEnvLoaded();
  model ??= defaultTextModel();
  assertProviderAvailable("responses", model);
  const input = system
    ? [
        { role: "system", content: [{ type: "input_text", text: system }] },
        { role: "user", content: [{ type: "input_text", text: prompt }] },
      ]
    : [
        {
          role: "user",
          content: [{ type: "input_text", text: prompt }],
        },
      ];

  const boundedTimeoutMs = Math.max(1_000, Math.min(timeoutMs, RESPONSES_TIMEOUT_MS));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), boundedTimeoutMs);
  let response: Response;
  try {
    response = await fetchWithRetry(`${openAIApiBase()}/responses`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${getOpenAIApiKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        input,
        max_output_tokens: maxOutputTokens,
        temperature,
      }),
    }, 4, () => claimOpenAIUsageBudget("responses", model));
  } catch (error) {
    if (isAbortError(error)) {
      await recordOpenAIUsage({
        kind: "responses",
        model,
        status: "error",
        schemaName: "text",
        note: `timeout after ${boundedTimeoutMs}ms`,
      });
      throw new Error(
        `OpenAI Responses API timed out after ${Math.round(boundedTimeoutMs / 1000)}s using ${model} for text.`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const body = await response.text();
    rememberProviderUnavailable("responses", model, response.status, body);
    await recordOpenAIUsage({
      kind: "responses",
      model,
      status: "error",
      schemaName: "text",
      note: body.slice(0, 500),
    });
    throw new Error(`OpenAI Responses API failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as ResponseOutput;
  await recordOpenAIUsage({
    kind: "responses",
    model,
    status: "ok",
    schemaName: "text",
    usage: payload.usage,
  });
  const text = extractOutputText(payload);
  if (!text) {
    throw new Error("OpenAI Responses API returned no text output.");
  }

  return text;
}

export async function openaiVisionStructuredOutput<T>({
  frames,
  prompt,
  ...options
}: VisionStructuredOutputOptions): Promise<T> {
  return openaiStructuredOutput<T>({
    ...options,
    prompt,
    imageInputs: frames.map((frame, index) => ({
      label:
        `Frame ${index + 1}\n` +
        `frameId: ${frame.frameId}\n` +
        `timestampSec: ${frame.timestampSec}`,
      dataUrl: frame.dataUrl,
    })),
  });
}

export async function generateImageWithOpenAI(
  prompt: string,
  options: ImageGenerationOptions = {},
): Promise<Buffer> {
  await ensureProviderEnvLoaded();
  const fallbackModel = fallbackImageModel();
  const models = Array.from(new Set([
    defaultImageModel(),
    ...(options.allowModelFallback === false ? [] : [fallbackModel]),
  ].filter(Boolean)));
  let lastErrorBody = "";
  const size = options.size ?? "1024x1024";
  const quality = options.quality ?? "low";
  const timeoutMs = options.timeoutMs === undefined
    ? IMAGE_GENERATION_TIMEOUT_MS
    : positiveTimeoutMs(options.timeoutMs, "image generation");

  for (const model of models) {
    try {
      assertProviderAvailable("images", model);
    } catch (error) {
      lastErrorBody = error instanceof Error ? error.message : String(error);
      continue;
    }
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    if (options.signal?.aborted) {
      controller.abort();
    } else {
      options.signal?.addEventListener("abort", abortFromCaller, { once: true });
    }
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchWithRetry(`${openAIApiBase()}/images/generations`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${getOpenAIApiKey()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          prompt,
          quality,
          size,
        }),
      }, Math.max(1, Math.min(4, Math.floor(options.requestAttempts ?? 4))), () =>
        claimOpenAIUsageBudget("images", model));
    } catch (error) {
      if (isAbortError(error)) {
        noteImageTimeout(model);
        throw new Error(
          `OpenAI image generation timed out after ${Math.round(timeoutMs / 1000)}s using ${model}.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abortFromCaller);
    }

    if (!response.ok) {
      const body = await response.text();
      rememberProviderUnavailable("images", model, response.status, body);
      await recordOpenAIUsage({
        kind: "image",
        model,
        status: "error",
        note: body.slice(0, 500),
      });
      lastErrorBody = `OpenAI image generation failed (${response.status}) using ${model}: ${body}`;
      const canTryFallback =
        options.allowModelFallback !== false &&
        model !== fallbackModel &&
        ((response.status === 400 &&
          /\b(model|unsupported|not found|does not exist|invalid_model)\b/i.test(body)) ||
          isProviderUnavailableFailure(response.status, body));
      if (canTryFallback) {
        console.warn(`[openai] Image model ${model} unavailable; falling back to ${fallbackModel}.`);
        continue;
      }
      throw new Error(lastErrorBody);
    }

    const payload = (await response.json()) as ImageGenerationResponse;
    noteImageSuccess();
    await recordOpenAIUsage({
      kind: "image",
      model,
      status: "ok",
      note: `quality=${quality} size=${size}`,
    });
    const b64 = payload.data?.[0]?.b64_json;
    if (!b64) {
      throw new Error(`OpenAI image generation using ${model} returned no image payload.`);
    }

    return Buffer.from(b64, "base64");
  }

  throw new Error(lastErrorBody || "OpenAI image generation failed.");
}

export async function generateImageWithOpenAIReferences(params: {
  prompt: string;
  images: ImageReferenceInput[];
  model?: string;
  size?: OpenAIImageSize;
  quality?: OpenAIImageQuality;
  timeoutMs?: number;
  requireImages?: boolean;
  requestAttempts?: number;
  allowModelFallback?: boolean;
}): Promise<Buffer> {
  if (params.images.length > MAX_IMAGE_EDIT_REFERENCES) {
    throw new Error(
      `OpenAI image edit supports at most ${MAX_IMAGE_EDIT_REFERENCES} reference images; received ${params.images.length}.`,
    );
  }
  if (params.images.length === 0) {
    if (params.requireImages) {
      throw new Error("OpenAI reference image generation requires at least one reference image.");
    }
    return generateImageWithOpenAI(params.prompt, {
      size: params.size,
      quality: params.quality,
      timeoutMs: params.timeoutMs,
      requestAttempts: params.requestAttempts,
      allowModelFallback: params.allowModelFallback,
    });
  }
  await ensureProviderEnvLoaded();

  const fallbackModel = fallbackImageModel();
  const models = Array.from(new Set([
    params.model?.trim() || defaultImageEditModel(),
    ...(params.allowModelFallback === false ? [] : [fallbackModel]),
  ].filter(Boolean)));
  let lastErrorBody = "";
  const quality = params.quality ?? process.env.OPENAI_HOOK_THUMBNAIL_QUALITY ?? "low";
  const size = params.size ?? process.env.OPENAI_HOOK_THUMBNAIL_SIZE ?? "1536x1024";
  const timeoutMs = params.timeoutMs === undefined
    ? IMAGE_EDIT_TIMEOUT_MS
    : positiveTimeoutMs(params.timeoutMs, "image edit");

  for (const model of models) {
    try {
      assertProviderAvailable("images", model);
    } catch (error) {
      lastErrorBody = error instanceof Error ? error.message : String(error);
      continue;
    }

    const form = new FormData();
    form.set("model", model);
    form.set("prompt", params.prompt);
    form.set("quality", quality);
    form.set("size", size);
    params.images.forEach((image, index) => {
      form.append(
        "image[]",
        new Blob([new Uint8Array(image.bytes)], { type: image.mimeType || "image/png" }),
        image.filename ?? `reference-${index + 1}.png`,
      );
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchWithRetry(`${openAIApiBase()}/images/edits`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${getOpenAIApiKey()}`,
        },
        body: form,
      }, Math.max(1, Math.min(4, Math.floor(params.requestAttempts ?? 4))), () =>
        claimOpenAIUsageBudget("images", model));
    } catch (error) {
      if (isAbortError(error)) {
        throw new Error(
          `OpenAI image edit timed out after ${Math.round(timeoutMs / 1000)}s using ${model}.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const body = await response.text();
      rememberProviderUnavailable("images", model, response.status, body);
      await recordOpenAIUsage({
        kind: "image",
        model,
        status: "error",
        note: body.slice(0, 500),
      });
      lastErrorBody = `OpenAI image edit failed (${response.status}) using ${model}: ${body}`;
      const canTryFallback =
        params.allowModelFallback !== false &&
        model !== fallbackModel &&
        ((response.status === 400 &&
          /\b(model|unsupported|not found|does not exist|invalid_model|edits?)\b/i.test(body)) ||
          isProviderUnavailableFailure(response.status, body));
      if (canTryFallback) {
        console.warn(`[openai] Image edit model ${model} unavailable; falling back to ${fallbackModel}.`);
        continue;
      }
      throw new Error(lastErrorBody);
    }

    const payload = (await response.json()) as ImageGenerationResponse;
    await recordOpenAIUsage({
      kind: "image",
      model,
      status: "ok",
      note: `edit references=${params.images.length} quality=${quality} size=${size}`,
    });
    const b64 = payload.data?.[0]?.b64_json;
    if (!b64) {
      throw new Error(`OpenAI image edit using ${model} returned no image payload.`);
    }

    return Buffer.from(b64, "base64");
  }

  throw new Error(lastErrorBody || "OpenAI image edit failed.");
}
