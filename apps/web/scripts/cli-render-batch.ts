/**
 * cli-render-batch — productionized CLI render pipeline from the 2026-07-02
 * dapital/cluely batches.
 *
 * Per workbook row: POST /api/generate on the local dev server (SSE; generate
 * does not take the server's global render lock), load the props JSON the
 * server wrote under GENERATED_DIR, rewrite every /generated/ asset URL to an
 * absolute URL on the dev server, render muted with the Remotion CLI (one
 * retry), rebuild the full audio mix with ffmpeg (per-segment narration with
 * atempo, music bed at the ducked volume, sfx via adelay), mux with -c:v copy,
 * and copy the company cover PNG next to the render as
 * `<company>-<variant>-cover.png`.
 *
 * The per-video pipeline itself lives in lib/renderOneExclusiveVideo.ts
 * (single source of truth shared with the exclusive queue worker); this file
 * owns the batch bookkeeping: workbook read, --start/--limit slicing, fanout
 * expansion, the result manifest, batch reports, and exit codes.
 *
 * The absolute-HTTP rewrite exists because Remotion CLI's --public-dir copy
 * proved unreliable for generated assets: the bundle cache does not key on
 * public-dir contents, and even fresh bundles (--bundle-cache=false) dropped
 * files from large generated dirs. Serving assets straight from the dev
 * server sidesteps the copy entirely — every layer (background, b-roll,
 * audio) takes the http branch when given absolute URLs.
 *
 * This script imports server-only modules, so it must run with the
 * react-server condition:
 *
 *   pnpm --filter @parkourforge/web exec \
 *     node --conditions=react-server --import tsx scripts/cli-render-batch.ts \
 *     --company=dapital --xlsx=/path/to/scripts.xlsx --start=1 --limit=10
 *
 * Dry-run by default: without --execute it only prints the planned items.
 * Args mirror scripts/dapital_batch_from_xlsx.py (workbook column A = script
 * number, B = angle, F = script text; the header row is skipped).
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isCompanyId } from "../config/brand";
import { isDirectExecution } from "../lib/_node/directExecution";
import { isPlaybookCompany } from "../lib/brandPlaybook";
import { isOpeningDiversificationEnabled } from "../lib/openingDiversification";
import { loadEnvFiles } from "../lib/_node/loadEnv";
import {
  exclusiveVariantId,
  readJsonExclusiveScripts,
  readXlsxExclusiveScripts,
  slugifyExclusiveAngle,
  type ExclusiveScriptRow,
} from "../lib/exclusiveBatchWorkbook";
import {
  buildCompositionContractBindingAudit,
  type CompositionContractBindingAudit,
  type CompositionContractLineBinding,
  type CompositionSelection,
} from "../lib/exclusiveCompositionBinding";
import {
  isCachedRender,
  renderOneExclusiveVideo,
  run,
  type BatchResult,
} from "../lib/renderOneExclusiveVideo";

// The per-video pipeline and its helpers moved to lib/renderOneExclusiveVideo
// (exclusive-queue rebuild §2.1). Re-exported here so existing importers
// (repair-dapital-render, tests) keep their `scripts/cli-render-batch` paths.
export {
  buildAudioMixGraph,
  buildAudioWav,
  buildExclusiveGenerateRequest,
  exclusiveContractDigest,
  isTrustedCachedCompositionAudit,
  isTrustedCachedCompositionAuditWithMedia,
  muxFinalVideo,
  quarantineUnreadyRender,
  readExclusiveContractAuthoritySidecar,
  readSseUntilDone,
  renderMutedWithRetry,
  requestExclusiveContractPreflight,
  requireExclusiveCachedAuthorityArtifacts,
  requireExclusiveContractAuthority,
  requireExclusiveDeterministicRenderQa,
  rewriteGeneratedAssetUrls,
  writeCompositionAudit,
  type AudioMixGraph,
  type AudioMixSources,
  type BatchResult,
  type CachedCompositionAudit,
  type CliRenderProps,
} from "../lib/renderOneExclusiveVideo";

export { buildCompositionContractBindingAudit };
export type {
  CompositionContractBindingAudit,
  CompositionContractLineBinding,
  CompositionSelection,
};

export type XlsxScriptRow = ExclusiveScriptRow;

export function publishReadyBatchExitCode(
  results: readonly BatchResult[],
  expectedCount: number,
): 0 | 1 {
  return results.length === expectedCount &&
    results.every((result) => result.status !== "failed" && result.publishReady === true)
    ? 0
    : 1;
}

const DEFAULT_BASE_URL = "http://127.0.0.1:3000";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(WEB_ROOT, "public");
const OPENING_FRAME_DIR = path.join(PUBLIC_DIR, "assets", "opening-frame");

export function slugifyAngle(value: string, fallback: string): string {
  return slugifyExclusiveAngle(value, fallback);
}

export function buildVariantId(number: number, angle: string): string {
  return exclusiveVariantId(number, angle);
}

/**
 * Mirrors scripts/dapital_batch_from_xlsx.py read_scripts(): first worksheet,
 * header row skipped, column A = number (falls back to the running count),
 * column B = angle, column F = script; rows before --start are skipped and at
 * most --limit rows are returned.
 */
/** JSON workbook from scripts/generate-scripts.ts: {scripts:[{number,angle,script}]} or a bare array. */
export function readJsonScripts(
  raw: string,
  options: { start: number; limit: number },
): XlsxScriptRow[] {
  return readJsonExclusiveScripts(raw, options);
}

export function readXlsxScripts(
  buffer: Buffer,
  options: { start: number; limit: number },
): XlsxScriptRow[] {
  return readXlsxExclusiveScripts(buffer, options);
}

async function resolveCoverSource(
  companyId: string,
  explicitPath: string | undefined,
): Promise<string | null> {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    if (!existsSync(resolved)) {
      throw new Error(`Cover image not found: ${resolved}`);
    }
    return resolved;
  }
  let names: string[] = [];
  try {
    names = await readdir(OPENING_FRAME_DIR);
  } catch {
    return null;
  }
  const match = names
    .filter((name) => name.toLowerCase().endsWith(".png"))
    .sort()
    .find((name) => name.startsWith(`${companyId}-`));
  return match ? path.join(OPENING_FRAME_DIR, match) : null;
}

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
    "Usage: pnpm --filter @parkourforge/web exec \\",
    "  node --conditions=react-server --import tsx scripts/cli-render-batch.ts \\",
    "  --xlsx=/path/to/scripts.xlsx [--company=dapital] [--start=1] [--limit=10] \\",
    `  [--base-url=${DEFAULT_BASE_URL}] [--script-mode=soft_ad_short] \\`,
    "  [--cover=/path/to/cover.png] [--concurrency=1] [--auto-repair-gate --repair-rounds=1] [--execute]",
    "",
    "Dry-run by default; pass --execute to generate, render, and mux.",
  ].join("\n");
}

export function parseExclusiveRenderConcurrency(value: string | undefined): number {
  const raw = value ?? "1";
  const parsed = Number(raw);
  // Operator 2026-07-19: the 8-core/30GB VPS runs mostly idle under
  // concurrency 1 — allow up to 4 Remotion browser workers per render.
  if (!/^\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < 1 || parsed > 4) {
    throw new Error(
      "--concurrency must be an integer from 1 to 4 for Exclusive production.",
    );
  }
  return parsed;
}

type CliArgs = {
  company: string;
  xlsxPath: string;
  start: number;
  limit: number;
  baseUrl: string;
  scriptMode: string;
  cover: string | undefined;
  concurrency: number;
  execute: boolean;
  gate: boolean;
  /** Operator speed mode: render + contract binding only. Skips the
   * neutral-bg QA re-render and the Twelve Labs final gate; artifacts
   * deliver as unscored instead of being quarantined. */
  skipFinalGate: boolean;
  autoRepairGate: boolean;
  repairRounds: number;
  deliverDir: string | undefined;
  fanout: number;
  resultManifest: string | undefined;
};

function parseArgs(): CliArgs {
  const company = argValue("company") ?? "dapital";
  if (!isCompanyId(company) && !isPlaybookCompany(company)) {
    throw new Error(`Unknown --company=${company}; add a playbook JSON (config/playbooks/) or see config/brand.ts.`);
  }
  const xlsxPath = argValue("xlsx");
  if (!xlsxPath) {
    throw new Error(`--xlsx is required.\n\n${usage()}`);
  }
  const start = Number.parseInt(argValue("start") ?? "1", 10);
  const limit = Number.parseInt(argValue("limit") ?? "10", 10);
  const concurrency = parseExclusiveRenderConcurrency(argValue("concurrency"));
  if (!Number.isFinite(start) || start < 1) {
    throw new Error("--start must be a positive integer.");
  }
  if (!Number.isFinite(limit) || limit < 1) {
    throw new Error("--limit must be a positive integer.");
  }
  return {
    company,
    xlsxPath: path.resolve(xlsxPath),
    start,
    limit,
    baseUrl: (argValue("base-url") ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
    scriptMode: argValue("script-mode") ?? "soft_ad_short",
    cover: argValue("cover"),
    concurrency,
    execute: hasFlag("execute"),
    // Post-render Twelve Labs is a delivery requirement. --no-gate may still
    // render a diagnostic file, but that file is quarantined and the item
    // returns failed instead of being counted as production output.
    gate: !hasFlag("no-gate"),
    skipFinalGate: hasFlag("skip-final-gate"),
    autoRepairGate: hasFlag("auto-repair-gate"),
    // First-pass publish-ready rate is the production KPI. Allow one bounded
    // repair attempt, but never enter repeated paid QA/render loops.
    repairRounds: 1,
    deliverDir: argValue("deliver-dir") ? path.resolve(argValue("deliver-dir")!) : undefined,
    resultManifest: argValue("result-manifest") ? path.resolve(argValue("result-manifest")!) : undefined,
    // Master x variant fan-out: each extra copy renders under variantId-fN.
    // Different variantIds change the TTS audio filenames, which reseed the
    // broll rotation/AI picks, and the background selection is random per
    // call — so fan-out copies differ without any server plumbing.
    fanout: Math.max(1, Math.min(20, Number.parseInt(argValue("fanout") ?? "1", 10) || 1)),
  };
}

async function main(): Promise<number> {
  const args = parseArgs();
  await loadEnvFiles(WEB_ROOT);
  // Env form of --skip-final-gate so a live batch channel can flip the mode
  // without changing its persisted scheduler command. Read after
  // loadEnvFiles so /opt .env.local reaches it on release layouts.
  if (process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1") {
    args.skipFinalGate = true;
  }
  if (args.skipFinalGate) {
    console.warn(
      "[batch] OPERATOR SPEED MODE: neutral-bg QA render and Twelve Labs final gate are skipped; renders deliver as unscored.",
    );
  }
  if (args.gate && !args.skipFinalGate) {
    const { isTwelveLabsConfigured } = await import("../lib/_node/twelveLabsConfig");
    if (!isTwelveLabsConfigured()) {
      console.error("Twelve Labs final QA is required for Exclusive production, but it is not configured.");
      return 1;
    }
  }
  // Imported dynamically after loadEnvFiles: GENERATED_DIR is resolved from
  // process.env at module load, and the server's world must win over the
  // compiled-in default.
  const generatedPaths = await import("../lib/generatedPaths");
  const artifactStore = await import("../lib/renderArtifactStore");
  const scripts = args.xlsxPath.endsWith(".json")
    ? readJsonScripts(await readFile(args.xlsxPath, "utf8"), { start: args.start, limit: args.limit })
    : readXlsxScripts(await readFile(args.xlsxPath), {
    start: args.start,
    limit: args.limit,
  });
  if (scripts.length === 0) {
    console.error("No scripts found in the workbook for the given --start/--limit.");
    return 1;
  }
  const coverSource = await resolveCoverSource(args.company, args.cover);
  if (!coverSource) {
    console.warn(
      `No cover PNG for ${args.company} under ${OPENING_FRAME_DIR}; covers will be skipped.`,
    );
  }

  console.log(`company:   ${args.company}`);
  console.log(`workbook:  ${args.xlsxPath} (rows ${args.start}+, limit ${args.limit})`);
  console.log(`server:    ${args.baseUrl}`);
  console.log(`generated: ${generatedPaths.GENERATED_DIR}`);
  console.log(`renders:   ${generatedPaths.GENERATED_RENDERS_DIR}`);
  console.log(`cover:     ${coverSource ?? "(none)"}`);
  console.log("");

  const fanoutIds = (baseVariantId: string): string[] =>
    Array.from({ length: args.fanout }, (_, i) => (i === 0 ? baseVariantId : `${baseVariantId}-f${i + 1}`));

  if (!args.execute) {
    for (const item of scripts) {
      for (const variantId of fanoutIds(item.variantId ?? buildVariantId(item.number, item.angle))) {
        const finalPath = generatedPaths.getGeneratedRenderPath(args.company, variantId);
        const status = isCachedRender(finalPath) ? "cached" : "will render";
        console.log(`[${item.number}] ${variantId} -> ${finalPath} (${status})`);
      }
    }
    console.log("\nDry run only: no server calls, renders, or file writes.");
    console.log("Re-run with --execute to run the pipeline.");
    return 0;
  }

  const ffmpegCheck = await run("ffmpeg", ["-version"]).catch(() => null);
  if (!ffmpegCheck || ffmpegCheck.code !== 0) {
    console.error("ffmpeg is required on PATH for the audio mix and mux steps.");
    return 1;
  }

  await mkdir(generatedPaths.GENERATED_RENDERS_DIR, { recursive: true });
  const workDir = await mkdtemp(path.join(os.tmpdir(), "cli-render-batch-"));
  console.log(`workdir:   ${workDir} (intermediates are kept for failed items)\n`);

  // Opaque batch key: artifact batchId + Twelve Labs sampling batch scope.
  // The queue worker passes a day-scoped key through the same parameter.
  const batchKey = `${args.company}:${path.basename(args.xlsxPath)}:${args.start}-${args.start + args.limit - 1}`;
  const results: BatchResult[] = [];
  const workItems = scripts.flatMap((item) =>
    fanoutIds(item.variantId ?? buildVariantId(item.number, item.angle))
      .map((variantId) => ({ ...item, variantId })),
  );
  const persistResults = async (): Promise<void> => {
    if (!args.resultManifest) return;
    await mkdir(path.dirname(args.resultManifest), { recursive: true });
    const tempPath = `${args.resultManifest}.${process.pid}.tmp`;
    await writeFile(tempPath, JSON.stringify({
      company: args.company,
      workbook: args.xlsxPath,
      expected: workItems.length,
      updatedAt: new Date().toISOString(),
      results,
    }, null, 2), "utf8");
    await rename(tempPath, args.resultManifest);
  };
  await persistResults();
  for (let itemIndex = 0; itemIndex < workItems.length; itemIndex += 1) {
    const item = workItems[itemIndex];
    const result = await renderOneExclusiveVideo({
      companyId: args.company,
      item,
      variantId: item.variantId,
      batchKey,
      workDir,
      baseUrl: args.baseUrl,
      scriptMode: args.scriptMode,
      concurrency: args.concurrency,
      gate: args.gate,
      speedMode: args.skipFinalGate,
      gateNeutralBackground: process.env.TWELVELABS_GATE_NEUTRAL_BG !== "0",
      autoRepairGate: args.autoRepairGate,
      repairRounds: args.repairRounds,
      deliverDir: args.deliverDir,
      coverSource,
      // PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1): env
      // resolved here after loadEnvFiles, never inside the render module.
      diversifyOpening: isOpeningDiversificationEnabled(process.env),
      workbookPath: args.xlsxPath,
      generatedPaths,
      artifactStore,
    });
    results.push(result);
    await persistResults();
  }

  console.log(`\n${JSON.stringify(results, null, 2)}`);
  const reportPath = path.join(
    args.deliverDir ?? path.dirname(generatedPaths.getGeneratedRenderPath(args.company, "batch")),
    `batch-report-${args.company}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`,
  );
  await writeFile(reportPath, JSON.stringify({ company: args.company, xlsx: args.xlsxPath, results }, null, 2), "utf8").catch(() => {});
  console.log(`report: ${reportPath}`);
  const succeeded = results.filter((result) => result.status !== "failed").length;
  const publishReady = results.filter((result) => result.publishReady === true).length;
  const repair = results.filter((result) => result.qaStatus === "repair").length;
  const unscored = results.filter((result) => result.qaStatus === "unscored").length;
  console.log(`SUMMARY: ${succeeded} rendered, ${publishReady} publish-ready, ${repair} repair, ${unscored} unscored, ${results.length - succeeded} failed out of ${results.length}`);
  // A completed mux, cached file, or scored repair is not success. The caller
  // gets exit 0 only when every reserved item has a current, contract-bound,
  // publish-ready pass which was eligible for delivery.
  if (args.skipFinalGate) {
    // Operator speed mode has no gate scores by design: the batch succeeds
    // when every item rendered and bound to its contract.
    return results.length === workItems.length &&
      results.every((result) => result.status !== "failed")
      ? 0
      : 1;
  }
  return publishReadyBatchExitCode(results, workItems.length);
}

if (isDirectExecution(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
