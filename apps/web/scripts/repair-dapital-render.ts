/**
 * Repair a rendered brand video using its TwelveLabs sidecar.
 *
 * Defaults to dapital; --company widens the same chain to other exclusive
 * companies (e.g. cluely). Keeps the original render immutable and writes:
 *   - props/<company>-<variant>-repair1.json
 *   - renders/<company>-<variant>-repair1.mp4
 *   - renders/<company>-<variant>-repair1.repair-plan.json
 *   - renders/<company>-<variant>-repair1.twelvelabs-qa.json
 */
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isCompanyId, type CompanyId } from "@/config/brand";
import { isDirectExecution } from "@/lib/_node/directExecution";
import { loadEnvFiles } from "@/lib/_node/loadEnv";
import { loadBrandPlaybook } from "@/lib/brandPlaybook";
import type { MainCompositionInputProps, TwelveLabsGateReport } from "@/lib/types";
import { getCompanyScopedVariantId, isSafeVariantId } from "@/lib/variant";
import {
  buildAudioWav,
  muxFinalVideo,
  parseExclusiveRenderConcurrency,
  renderMutedWithRetry,
  rewriteGeneratedAssetUrls,
  writeCompositionAudit,
  type CliRenderProps,
} from "./cli-render-batch";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function argValue(name: string): string | undefined {
  return process.argv
    .slice(2)
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.split("=")
    .slice(1)
    .join("=");
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function usage(): string {
  return [
    "Usage:",
    "  pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx scripts/repair-dapital-render.ts \\",
    "    --variant=xlsx-061-example [--company=dapital] [--repair-suffix=repair1] [--max-rounds=2] [--base-url=http://127.0.0.1:3000] [--execute]",
  ].join("\n");
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}

function assertSafeVariant(label: string, value: string): void {
  if (!isSafeVariantId(value)) {
    throw new Error(`${label} must be a lowercase safe variant id.`);
  }
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  return Math.max(1, Number.parseInt(value ?? String(fallback), 10) || fallback);
}

function defaultRepairSuffix(round: number): string {
  return `repair${round}`;
}

function needsRepair(report: TwelveLabsGateReport): boolean {
  return report.status === "completed" && (report.decision === "repair" || report.decision === "fail");
}

type GeneratedPathsModule = typeof import("@/lib/generatedPaths");
type DapitalRepairModule = typeof import("@/lib/dapitalRepair");
type TwelveLabsGateModule = typeof import("@/lib/twelveLabsFinalGate");

type RepairRoundResult = {
  sourceVariantId: string;
  repairVariantId?: string;
  planPath?: string;
  propsPath?: string;
  renderPath?: string;
  decision?: TwelveLabsGateReport["decision"];
  status?: TwelveLabsGateReport["status"];
  score?: number;
  accepted?: boolean;
  replacedCount: number;
  stopReason?: string;
};

async function runRepairRound(params: {
  companyId: CompanyId;
  sourceVariantId: string;
  repairVariantId: string;
  baseUrl: string;
  concurrency: number;
  execute: boolean;
  maxActions: number;
  generatedPaths: GeneratedPathsModule;
  dapitalRepair: DapitalRepairModule;
  twelveLabs: TwelveLabsGateModule;
}): Promise<RepairRoundResult> {
  const companyId = params.companyId;
  const sourcePropsPath = params.generatedPaths.getGeneratedPropsPath(companyId, params.sourceVariantId);
  const sourceRenderPath = params.generatedPaths.getGeneratedRenderPath(companyId, params.sourceVariantId);
  const sourceQaPath = sourceRenderPath.replace(/\.mp4$/i, ".twelvelabs-qa.json");
  if (!existsSync(sourcePropsPath)) {
    throw new Error(`Source props not found: ${sourcePropsPath}`);
  }
  if (!existsSync(sourceQaPath)) {
    throw new Error(`Source TwelveLabs QA sidecar not found: ${sourceQaPath}`);
  }
  const props = await readJson<MainCompositionInputProps>(sourcePropsPath);
  const report = await readJson<TwelveLabsGateReport>(sourceQaPath);
  if (!needsRepair(report)) {
    console.log(`No repair render needed: source gate status=${report.status} decision=${report.decision ?? "(none)"}`);
    return {
      sourceVariantId: params.sourceVariantId,
      status: report.status,
      decision: report.decision,
      score: report.publishScore,
      replacedCount: 0,
      stopReason: "source_not_repairable",
    };
  }

  const { props: repairedProps, plan } = await params.dapitalRepair.repairDapitalProps({
    props,
    companyId,
    report,
    sourceVariantId: params.sourceVariantId,
    repairVariantId: params.repairVariantId,
    maxActions: params.maxActions,
    planOnly: !params.execute,
    persistValidatedAuthority: async (authority) => {
      await params.generatedPaths.writeGeneratedJsonAtomically(
        params.generatedPaths.getGeneratedQualityContractPath(companyId, params.repairVariantId),
        authority,
      );
    },
  });
  repairedProps.audioSourceVariantId =
    props.audioSourceVariantId ?? params.sourceVariantId;

  const replaced = plan.actions.filter((action) => action.status === "replaced");
  const repairPropsPath = params.generatedPaths.getGeneratedPropsPath(companyId, params.repairVariantId);
  const repairRenderPath = params.generatedPaths.getGeneratedRenderPath(companyId, params.repairVariantId);
  const planPath = repairRenderPath.replace(/\.mp4$/i, ".repair-plan.json");
  await writeJson(repairPropsPath, repairedProps);
  await writeJson(planPath, plan);

  console.log(`source: ${params.sourceVariantId}`);
  console.log(`repair: ${params.repairVariantId}`);
  console.log(`actions: ${plan.actions.length}, replaced: ${replaced.length}`);
  for (const action of plan.actions) {
    console.log(
      `  line ${action.lineNumber} ${action.visualMode} ${action.status}` +
        (action.replacementUrl ? ` -> ${action.replacementUrl}` : "") +
        (action.reason ? ` (${action.reason.slice(0, 120)})` : ""),
    );
  }
  console.log(`props: ${repairPropsPath}`);
  console.log(`plan:  ${planPath}`);

  if (!params.execute) {
    console.log("Dry run: pass --execute to render and gate the repair variant.");
    return {
      sourceVariantId: params.sourceVariantId,
      repairVariantId: params.repairVariantId,
      planPath,
      propsPath: repairPropsPath,
      renderPath: repairRenderPath,
      status: report.status,
      decision: report.decision,
      score: report.publishScore,
      replacedCount: 0,
      stopReason: "dry_run",
    };
  }
  if (replaced.length === 0) {
    console.log("No b-roll slots were replaced; skipping render.");
    return {
      sourceVariantId: params.sourceVariantId,
      repairVariantId: params.repairVariantId,
      planPath,
      propsPath: repairPropsPath,
      renderPath: repairRenderPath,
      status: report.status,
      decision: report.decision,
      score: report.publishScore,
      replacedCount: 0,
      stopReason: "no_replacements",
    };
  }

  // Repair variant names are stable across deliberate reruns. A registry row
  // for an older accepted repair can therefore outlive missing/quarantined
  // bytes and would otherwise make the replacement MP4 appear ready as soon
  // as mux writes the same path. Revoke that authority before any new bytes.
  const artifactStore = await import("@/lib/renderArtifactStore");
  artifactStore.invalidateRenderArtifactAuthorityByFilePath(repairRenderPath);

  const workDir = await mkdtemp(path.join(os.tmpdir(), `${companyId}-repair-`));
  const scopedId = getCompanyScopedVariantId(companyId, params.repairVariantId);
  const mutedPropsPath = path.join(workDir, `${scopedId}-muted.json`);
  const mutedVideoPath = path.join(workDir, `${scopedId}-muted.mp4`);
  const wavPath = path.join(workDir, `${scopedId}.wav`);
  const qaPropsPath = path.join(workDir, `${scopedId}-qa-neutral.json`);
  const qaMutedPath = path.join(workDir, `${scopedId}-qa-neutral-muted.mp4`);
  const qaVideoPath = path.join(workDir, `${scopedId}-qa-neutral.mp4`);

  await writeFile(
    mutedPropsPath,
    JSON.stringify(rewriteGeneratedAssetUrls(repairedProps as CliRenderProps, params.baseUrl)),
  );
  console.log("render muted");
  await renderMutedWithRetry(mutedPropsPath, mutedVideoPath, params.concurrency);

  console.log("audio mix + mux");
  await buildAudioWav(repairedProps as CliRenderProps, params.generatedPaths.GENERATED_DIR, wavPath);
  await muxFinalVideo(mutedVideoPath, wavPath, repairRenderPath);
  await writeCompositionAudit(repairRenderPath, repairedProps as CliRenderProps, companyId, params.repairVariantId);

  const sourceCover = path.join(path.dirname(sourceRenderPath), `${getCompanyScopedVariantId(companyId, params.sourceVariantId)}-cover.png`);
  const repairCover = path.join(path.dirname(repairRenderPath), `${scopedId}-cover.png`);
  if (existsSync(sourceCover)) {
    await copyFile(sourceCover, repairCover).catch(() => {});
  }

  let gateVideoPath = repairRenderPath;
  try {
    await writeFile(
      qaPropsPath,
      JSON.stringify({
        ...rewriteGeneratedAssetUrls(repairedProps as CliRenderProps, params.baseUrl),
        qaNeutralBackground: true,
      }),
    );
    await renderMutedWithRetry(qaPropsPath, qaMutedPath, params.concurrency, ["--scale=0.5"]);
    await muxFinalVideo(qaMutedPath, wavPath, qaVideoPath);
    gateVideoPath = qaVideoPath;
  } catch (error) {
    console.warn(`neutral-bg QA render failed, gating delivered repair: ${error instanceof Error ? error.message.slice(0, 160) : error}`);
  }

  console.log("TwelveLabs gate");
  const repairReport = await params.twelveLabs.runTwelveLabsFinalGate({
    companyId,
    variantId: params.repairVariantId,
    scope: "production",
    videoPath: gateVideoPath,
    inputProps: repairedProps,
  });
  if (gateVideoPath !== repairRenderPath) {
    await copyFile(
      gateVideoPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"),
      repairRenderPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"),
    ).catch(() => {});
  }
  const finalPlan = params.dapitalRepair.markRepairPlanGate({ plan, report: repairReport });
  await writeJson(planPath, finalPlan);

  for (const tempPath of [
    mutedPropsPath,
    mutedVideoPath,
    wavPath,
    qaPropsPath,
    qaMutedPath,
    qaVideoPath,
    qaVideoPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"),
  ]) {
    await unlink(tempPath).catch(() => {});
  }

  console.log(
    `done ${repairRenderPath} (${statSync(repairRenderPath).size} bytes) ` +
      `gate=${repairReport.decision ?? repairReport.status} score=${repairReport.publishScore ?? "n/a"} ` +
      `accepted=${finalPlan.accepted ? "yes" : "no"}`,
  );
  return {
    sourceVariantId: params.sourceVariantId,
    repairVariantId: params.repairVariantId,
    planPath,
    propsPath: repairPropsPath,
    renderPath: repairRenderPath,
    status: repairReport.status,
    decision: repairReport.decision,
    score: repairReport.publishScore,
    accepted: finalPlan.accepted,
    replacedCount: replaced.length,
  };
}

async function main(): Promise<number> {
  const companyArg = argValue("company") ?? "dapital";
  if (!isCompanyId(companyArg)) {
    throw new Error(`Unknown --company=${companyArg}; see config/brand.ts.\n\n${usage()}`);
  }
  const companyId: CompanyId = companyArg;
  const initialVariantId = argValue("variant");
  if (!initialVariantId) {
    throw new Error(`--variant is required.\n\n${usage()}`);
  }
  assertSafeVariant("--variant", initialVariantId);
  const requestedMaxRounds = parsePositiveInt(argValue("max-rounds"), 1);
  const maxRounds = Math.min(2, requestedMaxRounds);
  if (requestedMaxRounds > maxRounds) {
    console.warn(`--max-rounds is capped at ${maxRounds}; sending remaining repairs to manual review.`);
  }
  const singleRepairSuffix = argValue("repair-suffix");
  if (singleRepairSuffix) {
    assertSafeVariant("--repair-suffix", singleRepairSuffix);
  }
  const baseUrl = (argValue("base-url") ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
  const concurrency = parseExclusiveRenderConcurrency(argValue("concurrency"));
  const maxActions = parsePositiveInt(argValue("max-actions"), 4);
  const execute = hasFlag("execute");

  await loadEnvFiles(WEB_ROOT);
  const generatedPaths = await import("@/lib/generatedPaths");
  const dapitalRepair = await import("@/lib/dapitalRepair");
  const twelveLabs = await import("@/lib/twelveLabsFinalGate");
  const brandLabel = companyId === "dapital"
    ? "Dapital"
    : loadBrandPlaybook(companyId)?.displayName ?? companyId;

  const results: RepairRoundResult[] = [];
  let sourceVariantId = initialVariantId;
  for (let round = 1; round <= maxRounds; round += 1) {
    const suffix = singleRepairSuffix && maxRounds === 1 ? singleRepairSuffix : defaultRepairSuffix(round);
    const repairVariantId = `${sourceVariantId}-${suffix}`;
    assertSafeVariant("repair variant", repairVariantId);
    console.log(`\n=== ${brandLabel} repair round ${round}/${maxRounds} ===`);
    const result = await runRepairRound({
      companyId,
      sourceVariantId,
      repairVariantId,
      baseUrl,
      concurrency,
      execute,
      maxActions,
      generatedPaths,
      dapitalRepair,
      twelveLabs,
    });
    results.push(result);

    if (!execute) {
      break;
    }
    if (!result.repairVariantId || result.stopReason) {
      break;
    }
    if (!result.accepted) {
      result.stopReason = "repair_not_accepted";
      break;
    }
    if (result.decision === "pass") {
      result.stopReason = "pass";
      break;
    }
    sourceVariantId = result.repairVariantId;
  }

  const final = results[results.length - 1];
  if (final) {
    const summaryPath = final.renderPath
      ? final.renderPath.replace(/\.mp4$/i, ".repair-chain.json")
      : generatedPaths.getGeneratedRenderPath(companyId, initialVariantId).replace(/\.mp4$/i, ".repair-chain.json");
    await writeJson(summaryPath, {
      companyId,
      initialVariantId,
      maxRounds,
      execute,
      createdAt: new Date().toISOString(),
      finalPublishCandidate:
        execute && final.accepted && final.repairVariantId ? final.repairVariantId : undefined,
      finalDecision: final.decision,
      finalScore: final.score,
      finalStopReason: final.stopReason,
      rounds: results,
    });
    console.log(`repair chain: ${summaryPath}`);
    if (execute && needsRepair({ status: final.status ?? "completed", decision: final.decision, publishScore: final.score, issues: [] })) {
      console.log("Stopped before pass; send the latest repair variant to manual review.");
    }
  }
  return 0;
}

if (isDirectExecution(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.stack ?? error.message : error);
      process.exitCode = 1;
    });
}
