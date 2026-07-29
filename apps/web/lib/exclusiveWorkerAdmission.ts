import "server-only";

import {
  DEFAULT_VPS_SCHEDULER_POLICY,
  collectVpsResourceSnapshot,
  evaluateVpsSchedulerGate,
  type VpsResourceSnapshot,
  type VpsSchedulerPolicy,
} from "@/lib/vpsRenderScheduler";

/**
 * Host admission for the exclusive lane (§4.6, A8).
 *
 * The daemon consumes the tick scheduler's gate math as a library: the same
 * RAM / disk-82% / load / process thresholds decide whether the box can take
 * more exclusive work — at claim time AND between phases, not only once.
 * The exclusive-vs-exclusive mutex branch is intentionally not requested
 * (kind "generic"): per-job concurrency is governed by CODEX_EXCLUSIVE_WORKERS
 * plus the snapshot's real process counts, not the batch-era single-run rule.
 */

export type ExclusiveAdmissionDecision =
  | { ok: true }
  | { ok: false; reason: string };

export function evaluateExclusiveWorkerAdmission(
  snapshot: VpsResourceSnapshot,
  policy: VpsSchedulerPolicy = DEFAULT_VPS_SCHEDULER_POLICY,
): ExclusiveAdmissionDecision {
  return evaluateVpsSchedulerGate(
    snapshot,
    policy,
    { kind: "generic", resourceClass: "render-heavy", resourceUnits: 1 },
    0,
    0,
  );
}

/**
 * A8 bidirectional yield input: remix renders are the active render processes
 * that are neither exclusive CLI work nor Remotion renders — in practice the
 * python worker's ffmpeg renders under the video-worker jobs dir. The
 * exclusive worker yields to these before entering its render-heavy phase.
 */
export function activeRemixRenderPids(snapshot: VpsResourceSnapshot): number[] {
  const exclusive = new Set(snapshot.activeExclusiveBatchPids);
  const remotion = new Set(snapshot.activeRemotionPids);
  return snapshot.activeRenderPids.filter((pid) => !exclusive.has(pid) && !remotion.has(pid));
}

export type ExclusiveAdmissionWaitDeps = {
  collectSnapshot?: () => Promise<VpsResourceSnapshot>;
  policy?: VpsSchedulerPolicy;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type ExclusiveAdmissionWaitParams = {
  /** Called each poll with a human-readable wait reason; a throw (queue abort)
   * propagates and cancels the wait. */
  onWaiting?: (reason: string) => Promise<void>;
  /** Yield to active remix renders before the render-heavy phase (A8). */
  yieldToRemixRenders?: boolean;
  /** Cap on the remix-yield portion so constant remix load cannot starve the
   * exclusive lane forever; the resource gate itself is waited on without a
   * deadline (an unhealthy box must not admit paid render work). */
  maxRemixYieldMs?: number;
  pollIntervalMs?: number;
};

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const DEFAULT_MAX_REMIX_YIELD_MS = 15 * 60_000;

/** Blocks until the shared-host gate admits render-heavy exclusive work. */
export async function waitForExclusiveRenderAdmission(
  params: ExclusiveAdmissionWaitParams = {},
  deps: ExclusiveAdmissionWaitDeps = {},
): Promise<void> {
  const collectSnapshot = deps.collectSnapshot ?? collectVpsResourceSnapshot;
  const policy = deps.policy ?? DEFAULT_VPS_SCHEDULER_POLICY;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const remixYieldDeadline = now() + (params.maxRemixYieldMs ?? DEFAULT_MAX_REMIX_YIELD_MS);

  for (;;) {
    const snapshot = await collectSnapshot();
    const decision = evaluateExclusiveWorkerAdmission(snapshot, policy);
    if (!decision.ok) {
      await params.onWaiting?.(decision.reason);
      await sleep(pollIntervalMs);
      continue;
    }
    if (params.yieldToRemixRenders) {
      const remixPids = activeRemixRenderPids(snapshot);
      if (remixPids.length > 0 && now() < remixYieldDeadline) {
        await params.onWaiting?.(
          `yielding to ${remixPids.length} active remix render${remixPids.length === 1 ? "" : "s"}`,
        );
        await sleep(pollIntervalMs);
        continue;
      }
    }
    return;
  }
}
