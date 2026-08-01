/**
 * Exclusive worker daemon configuration.
 *
 * Every env knob is read ONCE here at daemon start and passed down explicitly
 * (A10): phase code never falls back to process.env for GENERATED_DIR or
 * speedMode — a missing value must fail loudly at boot, not silently revert
 * to a compiled-in default (the two-GENERATED_DIR-worlds incident class).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isTopicCardsEnabled } from "@/lib/integrationStyle";
import { isOpeningDiversificationEnabled } from "@/lib/openingDiversification";

export type ExclusiveWorkerConcurrency = {
  enabled: boolean;
  /** Jobs in flight; clamp 1-4, default 3 when enabled without a count (A8). */
  concurrency: number;
};

export type ExclusiveWorkerConfig = {
  enabled: boolean;
  concurrency: number;
  /** Python video-worker origin the claim loop talks to. */
  workerBaseUrl: string;
  /** X-Worker-Token value (CODEX_REMOTE_WORKER_TOKEN). */
  workerToken: string;
  workerId: string;
  /** Explicit GENERATED_DIR; required when the lane is enabled (A10). */
  generatedDir: string;
  /** PARKOURFORGE_SKIP_FINAL_GATE=1 semantics (§4.4). */
  speedMode: boolean;
  /** PARKOURFORGE_DIVERSIFY_OPENING=1 (auto-attribution design §1): seeded
   * opening-frame diversification, resolved once at boot like speedMode.
   * Default off — render behavior is byte-identical when unset. */
  diversifyOpening: boolean;
  /** TWELVELABS_GATE_NEUTRAL_BG !== "0" (§4.4), resolved once at boot. */
  gateNeutralBackground: boolean;
  /** Local Next server for preflight + the single generate POST. */
  generateBaseUrl: string;
  /** Remotion browser workers per render, clamped 1-4 (§4.6). */
  renderConcurrency: number;
  /** Whole-box exclusive renders allowed at once. Media generation can still
   * overlap; this lease closes the admission-snapshot race between jobs. */
  renderJobConcurrency: number;
  webRoot: string;
  /** Ledger path pinned from webRoot, never process.cwd() (A6). */
  ledgerPath: string;
  /** Cross-process script-phase lock root, pinned from webRoot (A6). */
  generationLockRoot: string;
  /** Script-number allocator + accept receipts, pinned from webRoot. */
  scriptNumberStatePath: string;
  scriptReceiptsDir: string;
  /** Floor for the per-company script-number counter (migration aid). */
  scriptNumberFloor: number;
  claimIntervalMs: number;
  heartbeatIntervalMs: number;
  /** Minimum spacing between same-phase progress posts (A4: >=500ms). */
  progressThrottleMs: number;
  /** PARKOURFORGE_TOPIC_CARDS (topic-card design L0), resolved once at boot
   * like speedMode. Off = every topic-card touchpoint (assignment swap,
   * integration-style/receipt stamp, reviewer rubric) is inert and behavior
   * stays byte-identical. */
  topicCardsEnabled: boolean;
  /** Raw PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_<COMPANY> values captured
   * once at boot (A10) and parsed per company at authoring time. */
  integrationStyleWeightsEnv: Record<string, string>;
};

export const EXCLUSIVE_WORKER_DEFAULT_CONCURRENCY = 3;
export const EXCLUSIVE_WORKER_MIN_CONCURRENCY = 1;
export const EXCLUSIVE_WORKER_MAX_CONCURRENCY = 4;
export const EXCLUSIVE_WORKER_PROGRESS_THROTTLE_MS = 500;

/**
 * CODEX_EXCLUSIVE_WORKERS is both the feature flag and the concurrency knob:
 * unset/empty/"0" disables the lane entirely (legacy batch path unaffected);
 * a numeric value enables it clamped 1-4; a non-numeric truthy value (for
 * example "true") enables it at the default of 3 (A8).
 */
export function parseExclusiveWorkerConcurrency(raw: string | undefined): ExclusiveWorkerConcurrency {
  const value = (raw ?? "").trim();
  if (!value || value === "0" || /^(false|off|no)$/i.test(value)) {
    return { enabled: false, concurrency: 0 };
  }
  const parsed = Number.parseInt(value, 10);
  const concurrency = Number.isFinite(parsed) && `${parsed}` === value.replace(/^\+/, "")
    ? Math.max(
        EXCLUSIVE_WORKER_MIN_CONCURRENCY,
        Math.min(EXCLUSIVE_WORKER_MAX_CONCURRENCY, parsed),
      )
    : EXCLUSIVE_WORKER_DEFAULT_CONCURRENCY;
  return { enabled: true, concurrency };
}

export function resolveExclusiveWorkerConfig(
  env: NodeJS.ProcessEnv,
  webRoot: string,
): ExclusiveWorkerConfig {
  const { enabled, concurrency } = parseExclusiveWorkerConcurrency(env.CODEX_EXCLUSIVE_WORKERS);
  const generatedDir = env.GENERATED_DIR?.trim() ?? "";
  const workerToken = env.CODEX_REMOTE_WORKER_TOKEN?.trim() ?? "";
  const workerBaseUrl = (
    env.EXCLUSIVE_WORKER_BASE_URL?.trim() ||
    env.NEXT_PUBLIC_VIDEO_WORKER_BASE?.trim() ||
    "http://127.0.0.1:8789"
  ).replace(/\/+$/, "");
  if (enabled) {
    // Fail loudly at boot instead of silently reverting to a compiled-in
    // default GENERATED_DIR world or claiming without credentials (A10).
    if (!generatedDir) {
      throw new Error(
        "Exclusive worker requires GENERATED_DIR to be explicitly set in the unit environment.",
      );
    }
    if (!path.isAbsolute(generatedDir)) {
      throw new Error(`Exclusive worker GENERATED_DIR must be absolute (got "${generatedDir}").`);
    }
    if (!workerToken) {
      throw new Error(
        "Exclusive worker requires CODEX_REMOTE_WORKER_TOKEN to authenticate against the worker claim surface.",
      );
    }
  }
  // Release dirs ship apps/web/.local as a SYMLINK into the persistent
  // runtime dir. The script-phase state/receipt readers walk components with
  // O_NOFOLLOW and reject symlinked paths (ENOTDIR), and worker state must
  // survive release swaps anyway — resolve to the real directory up front.
  let localDir = path.join(webRoot, ".local");
  try {
    localDir = fs.realpathSync(localDir);
  } catch {
    // Dev trees have no .local yet; the unresolved path is created on use.
  }
  const integrationStyleWeightsEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (
      key.startsWith("PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_") &&
      typeof value === "string" && value.trim()
    ) {
      integrationStyleWeightsEnv[key] = value.trim();
    }
  }
  const scriptNumberFloorRaw = Number.parseInt(env.EXCLUSIVE_SCRIPT_NUMBER_FLOOR ?? "1", 10);
  // Server-owned render policy, mirroring the legacy batch defaults
  // (dapitalClientBatch serverRenderConcurrency / DEFAULT_BASE_URL).
  const renderConcurrencyRaw = Number(env.EXCLUSIVE_RENDER_CONCURRENCY ?? 1);
  const renderJobConcurrencyRaw = Number(env.EXCLUSIVE_RENDER_JOB_CONCURRENCY ?? 1);
  return {
    enabled,
    concurrency,
    workerBaseUrl,
    workerToken,
    workerId: env.EXCLUSIVE_WORKER_ID?.trim() ||
      `exclusive-node-${os.hostname()}-${process.pid}`,
    generatedDir,
    speedMode: env.PARKOURFORGE_SKIP_FINAL_GATE === "1",
    diversifyOpening: isOpeningDiversificationEnabled(
      env as Record<string, string | undefined>,
    ),
    gateNeutralBackground: env.TWELVELABS_GATE_NEUTRAL_BG !== "0",
    generateBaseUrl: (env.EXCLUSIVE_BATCH_BASE_URL?.trim() || "http://127.0.0.1:3000")
      .replace(/\/+$/, ""),
    renderConcurrency: Number.isInteger(renderConcurrencyRaw)
      ? Math.max(1, Math.min(4, renderConcurrencyRaw))
      : 1,
    renderJobConcurrency: Number.isInteger(renderJobConcurrencyRaw)
      ? Math.max(1, Math.min(4, renderJobConcurrencyRaw))
      : 1,
    webRoot,
    ledgerPath: env.SCRIPT_GENERATION_LEDGER_PATH?.trim() ||
      path.join(localDir, "script-ledger.json"),
    generationLockRoot: path.join(localDir, "exclusive-worker-locks"),
    scriptNumberStatePath: path.join(localDir, "exclusive-script-numbers.json"),
    scriptReceiptsDir: path.join(localDir, "exclusive-worker-receipts"),
    scriptNumberFloor: Number.isFinite(scriptNumberFloorRaw) && scriptNumberFloorRaw > 0
      ? scriptNumberFloorRaw
      : 1,
    claimIntervalMs: 5_000,
    heartbeatIntervalMs: 30_000,
    progressThrottleMs: EXCLUSIVE_WORKER_PROGRESS_THROTTLE_MS,
    topicCardsEnabled: isTopicCardsEnabled(env as Record<string, string | undefined>),
    integrationStyleWeightsEnv,
  };
}
