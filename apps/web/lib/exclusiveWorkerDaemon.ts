import "server-only";

import {
  isExclusiveJobAbortedError,
  exclusiveQueueBatchKey,
  exclusiveUtcDayKey,
  isExclusiveUtcDayKey,
  type ExclusivePhaseReporter,
  type ExclusiveQueueJob,
  type RenderOneExclusiveVideoFn,
} from "@/lib/exclusiveJobTypes";
import {
  createThrottledPhaseReporter,
  isConnectionRefusedError,
  type ExclusiveWorkerHttp,
} from "@/lib/exclusiveWorkerClient";
import type { ExclusiveAdmissionWaitParams } from "@/lib/exclusiveWorkerAdmission";
import type { ExclusiveScriptPhaseOutput } from "@/lib/exclusiveWorkerScriptPhase";

/**
 * Resident exclusive worker daemon (A1): claims per-video jobs from the
 * python queue over the remote-worker HTTP surface and runs the
 * script-authoring + render phases in-process. Stop/pause arrives as a
 * rejected progress post (A4); the daemon never auto-retries a job — a
 * failed exclusive job waits for human retry (A3).
 */

export type ExclusiveDaemonRuntimeConfig = {
  concurrency: number;
  renderJobConcurrency?: number;
  claimIntervalMs: number;
  heartbeatIntervalMs: number;
  progressThrottleMs: number;
  generatedDir: string;
  speedMode: boolean;
};

export type ExclusiveJobContext = {
  config: ExclusiveDaemonRuntimeConfig;
  http: ExclusiveWorkerHttp;
  renderOne: RenderOneExclusiveVideoFn;
  runScriptPhase: (params: {
    job: ExclusiveQueueJob;
    persistToJobRow: (output: ExclusiveScriptPhaseOutput) => Promise<void>;
  }) => Promise<ExclusiveScriptPhaseOutput>;
  waitForRenderAdmission: (params: ExclusiveAdmissionWaitParams) => Promise<void>;
  acquireRenderLease?: (onWaiting: (reason: string) => Promise<void>) => Promise<() => void>;
  makeWorkDir: (jobId: string) => Promise<string>;
  cleanupWorkDir: (workDir: string) => Promise<void>;
  log: (message: string) => void;
};

const FAIL_PHASE = "Worker failed";

/**
 * Runs one claimed job to a terminal report. Never throws for job-level
 * outcomes: failures are posted via /fail, queue-side stops unwind silently.
 */
export async function processExclusiveJob(
  job: ExclusiveQueueJob,
  ctx: ExclusiveJobContext,
): Promise<void> {
  const { http, config } = ctx;
  const reporter = createThrottledPhaseReporter({
    jobId: job.id,
    post: (update) => http.progress(job.id, update),
    throttleMs: config.progressThrottleMs,
  });
  let createdWorkDir = "";
  let releaseRenderLease: (() => void) | undefined;
  try {
    // The job row stores the bare UTC day (the only shape the python queue
    // accepts); the company-scoped composite is stamped on artifacts only.
    const dayKey = isExclusiveUtcDayKey(job.batchDayKey)
      ? job.batchDayKey
      : exclusiveUtcDayKey();
    const batchKey = exclusiveQueueBatchKey(job.companyId, dayKey);
    // A2.3: a generate_post_intent flag present at claim time belongs to the
    // same interrupted attempt, so the render module may not issue another
    // POST and can only recover from trusted cached artifacts. An explicit
    // human retry of FAILED opens a fresh attempt queue-side after A3's
    // orphan cooldown and clears the prior marker before this claim.
    const priorSpendIntent = job.generatePostIntent === true;

    await http.progress(job.id, {
      phase: "Worker claimed",
      progress: 1,
      ...(job.batchDayKey === dayKey ? {} : { batchDayKey: dayKey }),
    });

    await reporter({ phase: "Script authoring", progress: 5 });
    const authored = await ctx.runScriptPhase({
      job,
      persistToJobRow: (output) =>
        http.progress(job.id, {
          phase: "Script authoring",
          progress: 10,
          script: output.script,
          contract: output.contract,
          provenance: output.provenance,
          batchDayKey: dayKey,
        }),
    });

    // Between-phase gate re-check (A8): the box must still admit
    // render-heavy work after the (possibly long) script critical section.
    await ctx.waitForRenderAdmission({
      onWaiting: (reason) => reporter({ phase: "Waiting for slot", message: reason }),
      yieldToRemixRenders: false,
    });

    // A2.1: the durable spend-intent marker (the job row's monotonic
    // generate_post_intent flag) lands immediately BEFORE the single generate
    // POST — the render module awaits this hook at that exact edge. The post
    // is deliberately unthrottled and must succeed; a same-attempt resume
    // flag makes any new POST a refusal (A2.3 fail-closed, defense in depth
    // behind resumeWithPriorSpendIntent).
    const onBeforeGeneratePost = async (): Promise<void> => {
      if (priorSpendIntent) {
        throw new Error(
          `Job ${job.id} carries a spend-intent marker from a prior attempt; refusing a second generate POST without human retry.`,
        );
      }
      await http.progress(job.id, {
        phase: "Generating media",
        progress: 20,
        generatePostIntent: true,
      });
    };

    const workDir = job.workDir || (createdWorkDir = await ctx.makeWorkDir(job.id));
    const enrichedJob: ExclusiveQueueJob = {
      ...job,
      variantId: authored.script.variantId,
      scriptNumber: authored.script.number,
      script: authored.script,
      contract: authored.contract,
      provenance: authored.provenance,
      batchDayKey: dayKey,
      workDir,
    };

    // A8: yield to active remix renders before the render-heavy phase. The
    // interception happens at the module's own "Rendering" transition so the
    // paid generate POST and its media work are never delayed after spend.
    let renderAdmissionChecked = false;
    const onPhase: ExclusivePhaseReporter = async (update) => {
      if (update.phase === "Rendering" && !renderAdmissionChecked) {
        renderAdmissionChecked = true;
        if (ctx.acquireRenderLease) {
          releaseRenderLease = await ctx.acquireRenderLease((reason) =>
            reporter({ phase: "Waiting for slot", message: reason })
          );
        }
        await ctx.waitForRenderAdmission({
          onWaiting: (reason) => reporter({ phase: "Waiting for slot", message: reason }),
          yieldToRemixRenders: true,
        });
      }
      await reporter(update);
    };

    const result = await ctx.renderOne({
      job: enrichedJob,
      script: authored.script,
      contract: authored.contract,
      provenance: authored.provenance,
      company: job.companyId,
      workDir,
      generatedDir: config.generatedDir,
      speedMode: config.speedMode,
      batchKey,
      onPhase,
      onBeforeGeneratePost,
      resumeWithPriorSpendIntent: priorSpendIntent,
    });

    if (result.status === "failed") {
      await http.fail(
        job.id,
        FAIL_PHASE,
        result.error || `Render failed for ${result.variantId} without a recorded reason.`,
      );
      return;
    }

    // Exclusive completion requires the server-local finalPath (the python
    // side 400s without one) — a done/cached result that lost its output
    // path is a worker bug and must surface as a failure, not a 400 loop.
    const finalPath = result.outputPath?.trim() ?? "";
    if (!finalPath) {
      await http.fail(
        job.id,
        FAIL_PHASE,
        `Render reported ${result.status} for ${result.variantId} without an output path; cannot complete without a server-local finalPath.`,
      );
      return;
    }
    const terminalPhase = config.speedMode ? "Delivered unscored" : "Ready to post";
    await http.complete(job.id, terminalPhase, finalPath);
    if (createdWorkDir) {
      await ctx.cleanupWorkDir(createdWorkDir).catch(() => undefined);
      createdWorkDir = "";
    }
  } catch (error) {
    if (isExclusiveJobAbortedError(error)) {
      // The queue paused/stopped/deleted the job; it already owns the
      // terminal state — reporting /fail would resurrect it (A4).
      ctx.log(`[exclusive-worker] job ${job.id} aborted by queue: ${error.message}`);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    ctx.log(`[exclusive-worker] job ${job.id} failed: ${message}`);
    try {
      await ctx.http.fail(job.id, FAIL_PHASE, message);
    } catch (reportError) {
      ctx.log(
        `[exclusive-worker] could not report failure for job ${job.id}: ${
          reportError instanceof Error ? reportError.message : String(reportError)
        }`,
      );
    }
  } finally {
    releaseRenderLease?.();
  }
}

export type ExclusiveRenderLeasePool = {
  acquire: (onWaiting: (reason: string) => Promise<void>) => Promise<() => void>;
  activeCount: () => number;
  waitingCount: () => number;
};

/** Serialize whole-box renders inside the resident worker. Host admission is
 * snapshot-based; two jobs can otherwise both observe healthy RAM and start
 * 11-13 GiB Remotion compositors before either snapshot reflects the first. */
export function createExclusiveRenderLeasePool(limitRaw: number): ExclusiveRenderLeasePool {
  const limit = Number.isInteger(limitRaw) ? Math.max(1, Math.min(4, limitRaw)) : 1;
  let active = 0;
  const waiters: Array<(release: () => void) => void> = [];

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waiters.shift();
      if (next) {
        next(makeRelease());
        return;
      }
      active = Math.max(0, active - 1);
    };
  };

  return {
    acquire: async (onWaiting) => {
      if (active < limit) {
        active += 1;
        return makeRelease();
      }
      await onWaiting(`exclusive render lease busy (${active}/${limit})`);
      return new Promise<() => void>((resolve) => {
        waiters.push(resolve);
      });
    },
    activeCount: () => active,
    waitingCount: () => waiters.length,
  };
}

export type ExclusiveWorkerDaemonDeps = {
  http: ExclusiveWorkerHttp;
  renderOne: RenderOneExclusiveVideoFn;
  runScriptPhase: ExclusiveJobContext["runScriptPhase"];
  waitForRenderAdmission: ExclusiveJobContext["waitForRenderAdmission"];
  /** Non-blocking claim-time admission check (host gate). */
  checkClaimAdmission: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  makeWorkDir: ExclusiveJobContext["makeWorkDir"];
  cleanupWorkDir: ExclusiveJobContext["cleanupWorkDir"];
  log?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
};

export type ExclusiveWorkerDaemon = {
  run: () => Promise<void>;
  stop: () => void;
  inFlightCount: () => number;
};

export function createExclusiveWorkerDaemon(
  config: ExclusiveDaemonRuntimeConfig,
  deps: ExclusiveWorkerDaemonDeps,
): ExclusiveWorkerDaemon {
  const log = deps.log ?? ((message: string) => console.log(message));
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const inFlight = new Map<string, Promise<void>>();
  const renderLeases = createExclusiveRenderLeasePool(config.renderJobConcurrency ?? 1);
  let stopped = false;
  let loggedConnectionWait = false;

  const heartbeatOnce = async (): Promise<void> => {
    try {
      await deps.http.heartbeat([...inFlight.keys()]);
    } catch (error) {
      if (!isConnectionRefusedError(error)) {
        log(
          `[exclusive-worker] heartbeat failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  };

  const run = async (): Promise<void> => {
    const heartbeatTimer = setInterval(() => {
      void heartbeatOnce();
    }, config.heartbeatIntervalMs);
    heartbeatTimer.unref?.();
    try {
      while (!stopped) {
        if (inFlight.size >= config.concurrency) {
          await sleep(config.claimIntervalMs);
          continue;
        }
        let admission: { ok: boolean; reason?: string };
        try {
          admission = await deps.checkClaimAdmission();
        } catch (error) {
          // Fail closed: a broken resource snapshot must not admit paid work.
          admission = {
            ok: false,
            reason: error instanceof Error ? error.message : String(error),
          };
        }
        if (!admission.ok) {
          await sleep(config.claimIntervalMs);
          continue;
        }
        let claim: Awaited<ReturnType<ExclusiveWorkerHttp["claim"]>>;
        try {
          claim = await deps.http.claim();
          loggedConnectionWait = false;
        } catch (error) {
          if (isConnectionRefusedError(error)) {
            // A10: the extras namespace starts before the python worker;
            // idle through boot-order connection refusals.
            if (!loggedConnectionWait) {
              loggedConnectionWait = true;
              log("[exclusive-worker] worker API unreachable; waiting for it to come up.");
            }
          } else {
            log(
              `[exclusive-worker] claim failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
          await sleep(config.claimIntervalMs);
          continue;
        }
        if (!claim.claimed) {
          await sleep(config.claimIntervalMs);
          continue;
        }
        const job = claim.job;
        if (inFlight.has(job.id)) {
          // Defense in depth (A3): a requeue race (batch-action start/retry
          // against a live job) can hand this process a job it is already
          // running — never start a second concurrent attempt of it here.
          log(
            `[exclusive-worker] job ${job.id} is already in flight; ignoring duplicate claim.`,
          );
          await sleep(config.claimIntervalMs);
          continue;
        }
        const task = processExclusiveJob(job, {
          config,
          http: deps.http,
          renderOne: deps.renderOne,
          runScriptPhase: deps.runScriptPhase,
          waitForRenderAdmission: deps.waitForRenderAdmission,
          acquireRenderLease: (onWaiting) => renderLeases.acquire(onWaiting),
          makeWorkDir: deps.makeWorkDir,
          cleanupWorkDir: deps.cleanupWorkDir,
          log,
        }).finally(() => {
          inFlight.delete(job.id);
        });
        inFlight.set(job.id, task);
      }
    } finally {
      clearInterval(heartbeatTimer);
      await Promise.allSettled([...inFlight.values()]);
    }
  };

  return {
    run,
    stop: () => {
      stopped = true;
    },
    inFlightCount: () => inFlight.size,
  };
}
