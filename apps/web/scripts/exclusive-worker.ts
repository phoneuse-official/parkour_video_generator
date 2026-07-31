/**
 * exclusive-worker — resident Node claimer for the exclusive per-video job
 * queue (architecture map A1). Claims lane="exclusive" jobs from the python
 * video-worker over the remote-worker HTTP surface, runs the script-authoring
 * phase in-process, and hands the render phases to renderOneExclusiveVideo.
 *
 * Flag-gated: exits immediately (code 0) when CODEX_EXCLUSIVE_WORKERS is
 * unset/0 so the unit can be installed before the lane is enabled. All env is
 * read once here at boot and passed down explicitly (A10) — GENERATED_DIR and
 * speedMode never fall back to process.env inside phase code.
 *
 * This script imports server-only modules, so it must run with the
 * react-server condition:
 *
 *   pnpm --filter @parkourforge/web run worker:exclusive
 *   # = node --conditions=react-server --import tsx scripts/exclusive-worker.ts
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isDirectExecution } from "../lib/_node/directExecution";
import { loadEnvFiles } from "../lib/_node/loadEnv";
import type { RenderOneExclusiveVideoFn } from "../lib/exclusiveJobTypes";
import type { ExclusiveWorkerConfig } from "../lib/exclusiveWorkerConfig";
import {
  integrationStyleAllowsHardAd,
  type ActiveHardAdCandidate,
} from "../lib/integrationStyle";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Topic-card §5 hard-ad gate input: fetch the python worker's hard-ad list so
 * buildExclusiveGenerateRequest can resolve a hardAdId for contracts whose
 * integrationStyle allows an ad. Called only when PARKOURFORGE_TOPIC_CARDS is
 * on AND this job's contract carries an ad-eligible style. Best-effort per
 * the degradation ladder: any failure warns and returns undefined — the
 * render proceeds exactly as today, with no hardAdId.
 */
async function fetchActiveHardAds(
  workerBaseUrl: string,
): Promise<readonly ActiveHardAdCandidate[] | undefined> {
  try {
    const response = await fetch(`${workerBaseUrl}/api/hard-ads`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = await response.json() as { hardAds?: unknown };
    if (!Array.isArray(payload.hardAds)) return undefined;
    return payload.hardAds.filter(
      (ad): ad is ActiveHardAdCandidate =>
        !!ad && typeof ad === "object" &&
        typeof (ad as { id?: unknown }).id === "string",
    );
  } catch (error) {
    console.warn(
      `[exclusive-worker] hard-ad list fetch failed; rendering without a hard ad: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return undefined;
  }
}

/**
 * Bridge from the queue-level seam (lib/exclusiveJobTypes.ts) to the render
 * extraction's ExclusiveRenderJobInput. Render policy mirrors the retired
 * batch runner's server-owned args (dapitalClientBatch renderCliArgs):
 * soft_ad_short script mode, clamped Remotion concurrency, per-company cover,
 * auto-repair capped at 1 round for dapital. generatedPaths/renderArtifactStore
 * are imported here, after loadEnvFiles, so GENERATED_DIR resolves from the
 * daemon's explicit environment (A10).
 */
async function buildRenderAdapter(config: ExclusiveWorkerConfig): Promise<RenderOneExclusiveVideoFn> {
  const [renderModule, generatedPaths, artifactStore, clientBatch] = await Promise.all([
    import("../lib/renderOneExclusiveVideo"),
    import("../lib/generatedPaths"),
    import("../lib/renderArtifactStore"),
    import("../lib/dapitalClientBatch"),
  ]);
  return async (input) => {
    const coverImagePath = clientBatch.isExclusiveBatchClientId(input.company)
      ? clientBatch.defaultClientBatchParams(input.company).coverImagePath
      : "";
    // Topic-card §5: only an ad-eligible integrationStyle (receipt|cameo|
    // punchline, stamped at accept time under PARKOURFORGE_TOPIC_CARDS) ever
    // triggers the hard-ad list fetch. Flag off or style none/absent skips it
    // entirely — the render input and request stay byte-identical to today.
    const activeHardAds =
      config.topicCardsEnabled &&
      integrationStyleAllowsHardAd(input.contract.integrationStyle)
        ? await fetchActiveHardAds(config.workerBaseUrl)
        : undefined;
    return renderModule.renderOneExclusiveVideo({
      companyId: input.company,
      item: {
        number: input.script.number,
        angle: input.script.angle,
        script: input.script.script,
        variantId: input.script.variantId,
        qualityContract: input.contract,
        scriptProvenance: input.provenance,
      },
      variantId: input.script.variantId,
      batchKey: input.batchKey,
      workDir: input.workDir,
      baseUrl: config.generateBaseUrl,
      scriptMode: "soft_ad_short",
      concurrency: config.renderConcurrency,
      gate: true,
      speedMode: input.speedMode,
      gateNeutralBackground: config.gateNeutralBackground,
      autoRepairGate: input.company === "dapital",
      repairRounds: 1,
      ...(coverImagePath ? { coverSource: coverImagePath } : {}),
      ...(config.diversifyOpening ? { diversifyOpening: true } : {}),
      workbookPath: `exclusive-queue:${input.job.id}`,
      ...(activeHardAds ? { activeHardAds } : {}),
      generatedPaths,
      artifactStore,
      onPhase: (phase, progress, detail) =>
        input.onPhase({ phase, progress, ...(detail ? { message: detail } : {}) }),
      ...(input.onBeforeGeneratePost ? { preGeneratePost: input.onBeforeGeneratePost } : {}),
      resumeHints: { generatePostSent: input.resumeWithPriorSpendIntent === true },
    });
  };
}

async function main(): Promise<number> {
  await loadEnvFiles(WEB_ROOT);

  // Config first: env is read exactly once, before any GENERATED_DIR- or
  // cwd-sensitive module resolves (A10/A6).
  const { resolveExclusiveWorkerConfig } = await import("../lib/exclusiveWorkerConfig");
  const config = resolveExclusiveWorkerConfig(process.env, WEB_ROOT);
  if (!config.enabled) {
    console.log(
      "[exclusive-worker] CODEX_EXCLUSIVE_WORKERS is unset/0; exclusive lane disabled, exiting.",
    );
    return 0;
  }
  // A6: pin the shared dedup ledger to webRoot so every worker and the web
  // server agree on one ledger file regardless of process cwd. This must be
  // set before scriptGeneration resolves the path for its first append.
  if (!process.env.SCRIPT_GENERATION_LEDGER_PATH?.trim()) {
    process.env.SCRIPT_GENERATION_LEDGER_PATH = config.ledgerPath;
  }

  const [{ createExclusiveWorkerDaemon }, { createExclusiveWorkerHttp }] = await Promise.all([
    import("../lib/exclusiveWorkerDaemon"),
    import("../lib/exclusiveWorkerClient"),
  ]);
  const { runExclusiveScriptPhase } = await import("../lib/exclusiveWorkerScriptPhase");
  const {
    evaluateExclusiveWorkerAdmission,
    waitForExclusiveRenderAdmission,
  } = await import("../lib/exclusiveWorkerAdmission");
  const { collectVpsResourceSnapshot } = await import("../lib/vpsRenderScheduler");
  const renderOne = await buildRenderAdapter(config);

  const http = createExclusiveWorkerHttp({
    baseUrl: config.workerBaseUrl,
    workerToken: config.workerToken,
    workerId: config.workerId,
  });

  const daemon = createExclusiveWorkerDaemon(
    {
      concurrency: config.concurrency,
      claimIntervalMs: config.claimIntervalMs,
      heartbeatIntervalMs: config.heartbeatIntervalMs,
      progressThrottleMs: config.progressThrottleMs,
      generatedDir: config.generatedDir,
      speedMode: config.speedMode,
    },
    {
      http,
      renderOne,
      runScriptPhase: ({ job, persistToJobRow }) =>
        runExclusiveScriptPhase({
          job,
          generationLockRoot: config.generationLockRoot,
          scriptNumberStatePath: config.scriptNumberStatePath,
          scriptReceiptsDir: config.scriptReceiptsDir,
          scriptNumberFloor: config.scriptNumberFloor,
          persistToJobRow,
          // Topic-card §5 accept-time stamp; enabled=false keeps the phase
          // output byte-identical (no integrationStyle field anywhere).
          integrationStyle: {
            enabled: config.topicCardsEnabled,
            weightsEnv: config.integrationStyleWeightsEnv,
          },
        }),
      waitForRenderAdmission: (params) => waitForExclusiveRenderAdmission(params),
      checkClaimAdmission: async () => {
        const snapshot = await collectVpsResourceSnapshot();
        return evaluateExclusiveWorkerAdmission(snapshot);
      },
      // A10: the cli-render-batch- temp prefix keeps cleanup_vps_storage.py
      // reaping and the python shared-busy pattern matching for free.
      makeWorkDir: () => mkdtemp(path.join(os.tmpdir(), "cli-render-batch-")),
      cleanupWorkDir: (workDir) => rm(workDir, { recursive: true, force: true }),
    },
  );

  let stopSignals = 0;
  const stop = (signal: string): void => {
    stopSignals += 1;
    if (stopSignals > 1) {
      console.log(`[exclusive-worker] second ${signal}; exiting immediately.`);
      process.exit(1);
    }
    console.log(
      `[exclusive-worker] ${signal} received; no new claims, letting in-flight jobs finish.`,
    );
    daemon.stop();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  console.log(
    `[exclusive-worker] started: worker=${config.workerId} base=${config.workerBaseUrl} ` +
      `concurrency=${config.concurrency} speedMode=${config.speedMode ? "1" : "0"} ` +
      `generatedDir=${config.generatedDir}`,
  );
  await daemon.run();
  console.log("[exclusive-worker] stopped.");
  return 0;
}

if (isDirectExecution(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.stack ?? error.message : String(error));
      process.exitCode = 1;
    });
}
