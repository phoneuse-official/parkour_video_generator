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
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isCompanyId } from "../config/brand";
import { isDirectExecution } from "../lib/_node/directExecution";
import { isPlaybookCompany } from "../lib/brandPlaybook";
import { loadEnvFiles } from "../lib/_node/loadEnv";
import { computeBrollDensity } from "../lib/brollDensity";
import { narrationGainForText } from "../lib/ctaAudio";
import {
  exclusiveVariantId,
  readJsonExclusiveScripts,
  readXlsxExclusiveScripts,
  slugifyExclusiveAngle,
  type ExclusiveScriptRow,
} from "../lib/exclusiveBatchWorkbook";
import { validateExclusiveBrollMix } from "../lib/exclusiveBatchQuality";
import {
  exclusiveVisualContractDigest,
  isExclusiveVisualContractAuthority,
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContract,
  type ExclusiveVisualContractAuthority,
} from "../lib/exclusiveVisualContract";
import type { GenerateResponse, MainCompositionInputProps, TwelveLabsGateReport } from "../lib/types";
import { getCompanyScopedVariantId } from "../lib/variant";
import { internalWorkerProxyHeaders } from "../lib/workerProxyAccess";

// musicBed / sfxEvents are written by the beat-pipeline server branch and are
// not part of MainCompositionInputProps yet, so they are typed locally: the
// audio mix must work with props JSON from either server build.
type MusicBedProps = {
  enabled?: boolean;
  assetPath?: string;
  volume?: number;
  ducking?: { voiceActiveVolume?: number };
};

type SfxEventProps = {
  assetPath?: string;
  frame: number;
  volume?: number;
};

export type CliRenderProps = MainCompositionInputProps & {
  musicBed?: MusicBedProps;
  sfxEvents?: SfxEventProps[];
};

export type AudioMixSources = {
  /** Absolute narration file path per segment index; null renders silence. */
  narrationPaths: Array<string | null>;
  musicPath: string | null;
  /** Absolute sfx file path per sfxEvents index; null skips the event. */
  sfxPaths: Array<string | null>;
};

export type AudioMixGraph = {
  inputArgs: string[];
  filterComplex: string;
  totalDurationSec: number;
};

export type XlsxScriptRow = ExclusiveScriptRow;

export function buildExclusiveGenerateRequest(params: {
  companyId: string;
  variantId: string;
  item: XlsxScriptRow;
  scriptMode: string;
  authoritativeContractDigest?: string;
  preflightOnly?: boolean;
}): Record<string, unknown> {
  return {
    companyId: params.companyId,
    variantId: params.variantId,
    script: params.item.script,
    ...(params.item.qualityContract
      ? { qualityContract: params.item.qualityContract }
      : {}),
    enableBroll: true,
    creativeMode: "diverse",
    enableCreativeDiversity: true,
    recordCreativeUsage: true,
    scriptMode: params.scriptMode,
    ...(params.authoritativeContractDigest
      ? { authoritativeContractDigest: params.authoritativeContractDigest }
      : {}),
    ...(params.preflightOnly ? { preflightOnly: true } : {}),
  };
}

export type BatchResult = {
  number: number;
  variantId: string;
  status: "done" | "cached" | "failed";
  gate?: string;
  repairCandidate?: string;
  repairScore?: number;
  repairChain?: string;
  qaStatus?: "pass" | "repair" | "fail" | "unscored";
  gateScore?: number;
  publishReady?: boolean;
  contractDigest?: string;
  outputPath?: string;
  error?: string;
};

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
const MIN_FINAL_RENDER_BYTES = 5_000_000;
const SSE_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const RENDER_ATTEMPTS = 2;
const MONO_48K =
  "aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(WEB_ROOT, "public");
const OPENING_FRAME_DIR = path.join(PUBLIC_DIR, "assets", "opening-frame");

export function slugifyAngle(value: string, fallback: string): string {
  return slugifyExclusiveAngle(value, fallback);
}

export function buildVariantId(number: number, angle: string): string {
  return exclusiveVariantId(number, angle);
}

export function rewriteGeneratedAssetUrls(
  props: CliRenderProps,
  assetBaseUrl: string,
): CliRenderProps {
  const base = assetBaseUrl.replace(/\/+$/, "");
  const toAbsolute = (url: string): string =>
    url.startsWith("/generated/") ? `${base}${url}` : url;
  const rewriteBroll = <T extends { url: string }>(broll: T): T => ({
    ...broll,
    url: toAbsolute(broll.url),
  });
  return {
    ...props,
    assetBaseUrl: base,
    disableAudio: true,
    disableSfx: true,
    background: props.background
      ? {
          ...props.background,
          path: toAbsolute(props.background.path),
          clips: props.background.clips?.map((clip) => ({
            ...clip,
            path: toAbsolute(clip.path),
          })),
        }
      : props.background,
    segments: props.segments.map((segment) => ({
      ...segment,
      audioUrl: toAbsolute(segment.audioUrl),
      broll: segment.broll ? rewriteBroll(segment.broll) : segment.broll,
      brolls: segment.brolls?.map(rewriteBroll),
    })),
    spanningBrolls: props.spanningBrolls?.map(rewriteBroll),
  };
}

/**
 * ffmpeg graph mirroring the server's audio behavior: narration segments are
 * padded/trimmed to their frame duration (atempo applied when the segment
 * plays back faster), concatenated, then mixed with the looped music bed at
 * its ducked volume and each sfx event delayed to frame/fps*1000 ms.
 * amix uses duration=first + normalize=0 so the narration length wins and
 * levels are not rescaled.
 */
export function buildAudioMixGraph(
  props: CliRenderProps,
  sources: AudioMixSources,
): AudioMixGraph {
  if (props.segments.length === 0) {
    throw new Error("Props contain no segments; cannot build an audio mix.");
  }
  const fps = props.fps ?? 30;
  const inputArgs: string[] = [];
  const filters: string[] = [];
  const segmentLabels: string[] = [];
  const mixLabels: string[] = [];
  let inputCount = 0;
  let totalSec = 0;

  props.segments.forEach((segment, index) => {
    const durationSec = Math.max(0.05, segment.durationInFrames / fps);
    const label = `s${index}`;
    const narrationPath = sources.narrationPaths[index] ?? null;
    if (!narrationPath) {
      filters.push(
        `anullsrc=r=48000:cl=mono,atrim=0:${durationSec.toFixed(3)},asetpts=N/SR/TB[${label}]`,
      );
    } else {
      const inputIndex = inputCount;
      inputCount += 1;
      inputArgs.push("-i", narrationPath);
      const rate = segment.audioPlaybackRate ?? 1;
      const atempo = Math.abs(rate - 1) > 1e-6 ? `,atempo=${rate.toFixed(4)}` : "";
      const gain = narrationGainForText(segment.text);
      const volume = Math.abs(gain - 1) > 1e-6 ? `,volume=${gain.toFixed(3)}` : "";
      filters.push(
        `[${inputIndex}:a]${MONO_48K}${atempo}${volume},apad,atrim=0:${durationSec.toFixed(3)},asetpts=N/SR/TB[${label}]`,
      );
    }
    segmentLabels.push(`[${label}]`);
    totalSec += durationSec;
  });

  if (sources.musicPath) {
    const inputIndex = inputCount;
    inputCount += 1;
    inputArgs.push("-stream_loop", "-1", "-i", sources.musicPath);
    const volume = props.musicBed?.ducking?.voiceActiveVolume ?? props.musicBed?.volume ?? 0.12;
    filters.push(
      `[${inputIndex}:a]${MONO_48K},volume=${volume.toFixed(3)},atrim=0:${totalSec.toFixed(3)}[mus]`,
    );
    mixLabels.push("[mus]");
  }

  (props.sfxEvents ?? []).forEach((event, eventIndex) => {
    const sfxPath = sources.sfxPaths[eventIndex] ?? null;
    if (!sfxPath) {
      return;
    }
    const inputIndex = inputCount;
    inputCount += 1;
    inputArgs.push("-i", sfxPath);
    const delayMs = Math.max(0, Math.round((event.frame / fps) * 1000));
    filters.push(
      `[${inputIndex}:a]${MONO_48K},volume=${(event.volume ?? 0.3).toFixed(3)},adelay=${delayMs}[x${eventIndex}]`,
    );
    mixLabels.push(`[x${eventIndex}]`);
  });

  filters.push(
    `${segmentLabels.join("")}concat=n=${segmentLabels.length}:v=0:a=1,atrim=0:${totalSec.toFixed(3)}[narr]`,
  );
  if (mixLabels.length > 0) {
    filters.push(
      `[narr]${mixLabels.join("")}amix=inputs=${mixLabels.length + 1}:duration=first:dropout_transition=0:normalize=0[outa]`,
    );
  } else {
    filters.push("[narr]anull[outa]");
  }

  return {
    inputArgs,
    filterComplex: filters.join(";"),
    totalDurationSec: totalSec,
  };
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

// --- Runtime pieces (server calls, subprocesses, per-item pipeline). ---

export async function readSseUntilDone<T>(
  url: string,
  body: unknown,
  onProgress?: (stage: string) => void,
): Promise<T> {
  // node:http instead of fetch: undici's default bodyTimeout terminates the
  // SSE stream after 300s of read inactivity — far below SSE_IDLE_TIMEOUT_MS,
  // and generate stages (AI images, TTS alignment) legitimately stay silent
  // for many minutes on a loaded box.
  const target = new URL(url);
  const httpModule = target.protocol === "https:" ? https : http;
  const payload = JSON.stringify(body);
  return await new Promise<T>((resolve, reject) => {
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = (error: Error | null, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(idleTimer);
      request.destroy();
      if (error) reject(error);
      else resolve(value as T);
    };
    const resetIdleTimer = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => settle(new Error(`${url} produced no SSE events for ${SSE_IDLE_TIMEOUT_MS / 1000}s.`)),
        SSE_IDLE_TIMEOUT_MS,
      );
    };
    const request = httpModule.request(
      target,
      {
        method: "POST",
        headers: Object.fromEntries(internalWorkerProxyHeaders({
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "Content-Length": String(Buffer.byteLength(payload)),
        })),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          let text = "";
          response.on("data", (chunk: Buffer) => {
            text = (text + chunk.toString()).slice(0, 300);
          });
          response.on("end", () =>
            settle(new Error(`POST ${url} failed: HTTP ${status}${text ? ` ${text}` : ""}`)),
          );
          response.on("error", (error: Error) => settle(error));
          return;
        }
        let buffer = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          resetIdleTimer();
          buffer += chunk;
          let separatorIndex: number;
          while ((separatorIndex = buffer.indexOf("\n\n")) !== -1) {
            const block = buffer.slice(0, separatorIndex);
            buffer = buffer.slice(separatorIndex + 2);
            let event = "message";
            let data = "";
            for (const line of block.split("\n")) {
              if (line.startsWith("event:")) {
                event = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                data += line.slice(5).trim();
              }
            }
            if (!data) {
              continue;
            }
            try {
              if (event === "progress") {
                const parsed = JSON.parse(data) as { stage?: string; message?: string };
                const stage = parsed.stage ?? parsed.message;
                if (stage) {
                  onProgress?.(stage);
                }
              } else if (event === "done") {
                settle(null, JSON.parse(data) as T);
                return;
              } else if (event === "error") {
                const parsed = JSON.parse(data) as { message?: string };
                settle(new Error(parsed.message ?? `POST ${url} returned an SSE error event.`));
                return;
              }
            } catch (error) {
              settle(error instanceof Error ? error : new Error(String(error)));
              return;
            }
          }
        });
        response.on("end", () =>
          settle(new Error(`POST ${url}: SSE stream ended before a done event.`)),
        );
        response.on("error", (error: Error) => settle(error));
      },
    );
    request.on("error", (error: Error) => settle(error));
    resetIdleTimer();
    request.end(payload);
  });
}

export function requireExclusiveContractAuthority(
  value: unknown,
  companyId: string,
  script: string,
): ExclusiveVisualContractAuthority {
  if (!isExclusiveVisualContractAuthority(value)) {
    throw new Error("generation server did not return a valid authoritative visual contract");
  }
  const issues = validateExclusiveVisualContractBinding(value.contract, companyId, script);
  if (issues.length > 0) {
    throw new Error(`generation server returned an authority for the wrong selection: ${issues.join(" ")}`);
  }
  return value;
}

export async function readExclusiveContractAuthoritySidecar(params: {
  filePath: string;
  companyId: string;
  script: string;
  expectedDigest: string;
}): Promise<ExclusiveVisualContractAuthority> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(params.filePath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `authoritative quality-contract sidecar is missing or malformed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const authority = requireExclusiveContractAuthority(
    value,
    params.companyId,
    params.script,
  );
  if (authority.digest !== params.expectedDigest) {
    throw new Error(
      `authoritative quality-contract sidecar does not match preflight ` +
        `(${params.expectedDigest} -> ${authority.digest})`,
    );
  }
  return authority;
}

export async function requireExclusiveCachedAuthorityArtifacts(params: {
  sidecarPath: string;
  propsPath: string;
  companyId: string;
  script: string;
  expectedDigest: string;
}): Promise<void> {
  await readExclusiveContractAuthoritySidecar({
    filePath: params.sidecarPath,
    companyId: params.companyId,
    script: params.script,
    expectedDigest: params.expectedDigest,
  });
  let props: { authoritativeQualityContract?: unknown };
  try {
    props = JSON.parse(await readFile(params.propsPath, "utf8")) as {
      authoritativeQualityContract?: unknown;
    };
  } catch (error) {
    throw new Error(
      `cached props are missing or malformed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const propsAuthority = requireExclusiveContractAuthority(
    props.authoritativeQualityContract,
    params.companyId,
    params.script,
  );
  if (propsAuthority.digest !== params.expectedDigest) {
    throw new Error(
      `cached props authority does not match preflight ` +
        `(${params.expectedDigest} -> ${propsAuthority.digest})`,
    );
  }
}

async function postJsonOnce<T>(url: string, body: unknown): Promise<T> {
  const target = new URL(url);
  const httpModule = target.protocol === "https:" ? https : http;
  const payload = JSON.stringify(body);
  return await new Promise<T>((resolve, reject) => {
    const request = httpModule.request(target, {
      method: "POST",
      headers: Object.fromEntries(internalWorkerProxyHeaders({
        "Content-Type": "application/json",
        Accept: "application/json",
        "Content-Length": String(Buffer.byteLength(payload)),
      })),
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
        if (text.length > 4 * 1024 * 1024) {
          request.destroy(new Error(`POST ${url} returned an oversized preflight response.`));
        }
      });
      response.on("end", () => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          reject(new Error(`POST ${url} failed: HTTP ${status}${text ? ` ${text.slice(0, 300)}` : ""}`));
          return;
        }
        try {
          resolve(JSON.parse(text) as T);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      response.on("error", reject);
    });
    request.setTimeout(60_000, () => {
      request.destroy(new Error(`POST ${url} timed out during no-spend contract preflight.`));
    });
    request.on("error", reject);
    request.end(payload);
  });
}

export async function requestExclusiveContractPreflight(params: {
  url: string;
  request: Record<string, unknown>;
  companyId: string;
  script: string;
}): Promise<ExclusiveVisualContractAuthority> {
  const response = await postJsonOnce<{
    authoritativeQualityContract?: unknown;
  }>(params.url, { ...params.request, preflightOnly: true });
  return requireExclusiveContractAuthority(
    response.authoritativeQualityContract,
    params.companyId,
    params.script,
  );
}

type RunResult = { code: number; stdout: string; stderr: string };

function run(
  command: string,
  args: string[],
  options: { cwd?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-8000);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8000);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export async function renderMutedWithRetry(
  mutedPropsPath: string,
  outputPath: string,
  concurrency: number,
  extraArgs: string[] = [],
): Promise<void> {
  let lastError = "";
  for (let attempt = 1; attempt <= RENDER_ATTEMPTS; attempt += 1) {
    const result = await run(
      "pnpm",
      [
        "exec",
        "remotion",
        "render",
        "remotion/index.ts",
        "Main",
        outputPath,
        `--props=${mutedPropsPath}`,
        `--concurrency=${concurrency}`,
        "--timeout=120000",
        "--muted",
        "--bundle-cache=false",
        ...extraArgs,
      ],
      { cwd: WEB_ROOT },
    );
    if (result.code === 0) {
      return;
    }
    lastError = (result.stderr || result.stdout).slice(-400);
    console.warn(`    render attempt ${attempt}/${RENDER_ATTEMPTS} failed: ${lastError}`);
  }
  throw new Error(`remotion render failed ${RENDER_ATTEMPTS} times: ${lastError}`);
}

function resolveGeneratedFile(generatedDir: string, url: string): string | null {
  if (!url.startsWith("/generated/")) {
    return null;
  }
  const parts = url
    .slice("/generated/".length)
    .split("/")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  const filePath = path.join(generatedDir, ...parts);
  return existsSync(filePath) ? filePath : null;
}

function resolvePublicFile(relativePath: string): string | null {
  const cleaned = relativePath.replace(/^\/+/, "");
  if (!cleaned) {
    return null;
  }
  const filePath = path.join(PUBLIC_DIR, cleaned);
  return existsSync(filePath) ? filePath : null;
}

function resolveAudioMixSources(
  props: CliRenderProps,
  generatedDir: string,
): AudioMixSources {
  const narrationPaths = props.segments.map((segment, index) => {
    const narrationPath = resolveGeneratedFile(generatedDir, segment.audioUrl);
    if (!narrationPath && segment.audioUrl) {
      console.warn(`    missing narration for segment ${index}: ${segment.audioUrl}`);
    }
    return narrationPath;
  });
  const musicBed = props.musicBed;
  const musicPath =
    musicBed?.enabled && musicBed.assetPath
      ? resolvePublicFile(musicBed.assetPath)
      : null;
  const sfxPaths = (props.sfxEvents ?? []).map((event) =>
    event.assetPath ? resolvePublicFile(event.assetPath) : null,
  );
  return { narrationPaths, musicPath, sfxPaths };
}

export async function buildAudioWav(
  props: CliRenderProps,
  generatedDir: string,
  wavPath: string,
): Promise<void> {
  const graph = buildAudioMixGraph(props, resolveAudioMixSources(props, generatedDir));
  const result = await run("ffmpeg", [
    "-y",
    ...graph.inputArgs,
    "-filter_complex",
    graph.filterComplex,
    "-map",
    "[outa]",
    "-c:a",
    "pcm_s16le",
    "-ar",
    "48000",
    wavPath,
  ]);
  if (result.code !== 0) {
    throw new Error(`ffmpeg audio mix failed: ${result.stderr.slice(-400)}`);
  }
}

type CompositionBrollRow = {
  atSec: number;
  holdSec: number;
  kind: string;
  source: string;
  title: string;
  url: string;
  libraryClipId?: string;
  sourceManifest?: string;
  rightsStatus?: string;
  allowedUse?: string;
  qaStatus?: string;
  approvalBasis?: string;
  sopSlotType?: string;
  librarySlotTypes?: string[];
};

export type CompositionContractLineBinding = {
  lineNumber: number;
  spokenTextSha256: string;
  actualSpokenTextSha256: string | null;
  expectation: string;
  slot: string;
  authorizedAssetIds: string[];
  actualAssetIds: string[];
  generatedVisualCount: number;
  unboundVisualCount: number;
  allowAiConcept: boolean;
  continuePreviousVisual: boolean;
  valid: boolean;
};

export type CompositionContractBindingAudit = {
  version: ExclusiveVisualContract["version"];
  companyId: string;
  scriptSha256: string;
  contractDigest: string;
  bindingValid: boolean;
  issues: string[];
  lines: CompositionContractLineBinding[];
};

export type CachedCompositionAudit = {
  mixDecision?: {
    ok?: boolean;
    generatedConceptCount?: number;
    galleryCount?: number;
  };
  contractBinding?: CompositionContractBindingAudit;
};

export type CompositionSelection = {
  companyId: string;
  script: string;
  qualityContract?: ExclusiveVisualContract;
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function exclusiveContractDigest(contract: ExclusiveVisualContract): string {
  return exclusiveVisualContractDigest(contract);
}

function segmentBrolls(segment: Record<string, unknown> | undefined): Array<Record<string, unknown>> {
  if (!segment) return [];
  const brolls = segment.brolls;
  if (Array.isArray(brolls) && brolls.length > 0) {
    return brolls.filter(
      (item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item),
    );
  }
  const broll = segment.broll;
  return broll && typeof broll === "object" && !Array.isArray(broll)
    ? [broll as Record<string, unknown>]
    : [];
}

/** Bind a rendered composition back to the exact server-reserved selection.
 * A global "mix looks okay" bit is not enough: every line must either use an
 * asset authorized for that line, consume the single contracted AI concept,
 * or be the explicitly approved zero-cost visual continuation. */
export function buildCompositionContractBindingAudit(
  props: CliRenderProps,
  selection: CompositionSelection,
): CompositionContractBindingAudit | undefined {
  const contract = selection.qualityContract;
  if (!contract) return undefined;
  const issues = validateExclusiveVisualContractBinding(
    contract,
    selection.companyId,
    selection.script,
  );
  const segments = (props as { segments?: Array<Record<string, unknown>> }).segments ?? [];
  const spanningBrolls = (props as { spanningBrolls?: Array<Record<string, unknown>> }).spanningBrolls ?? [];
  if (spanningBrolls.length > 0) {
    issues.push("Contract-bound compositions cannot contain unassigned cross-line B-roll.");
  }
  const segmentsByLine = new Map<number, Record<string, unknown>>();
  for (const segment of segments) {
    const lineNumber = Number(segment.lineNumber);
    if (Number.isInteger(lineNumber) && !segmentsByLine.has(lineNumber)) {
      segmentsByLine.set(lineNumber, segment);
    }
  }
  const lines = contract.lines.map((line): CompositionContractLineBinding => {
    const segment = segmentsByLine.get(line.lineNumber);
    const brolls = segmentBrolls(segment);
    const actualAssetIds = [...new Set(
      brolls
        .map((broll) => typeof broll.libraryClipId === "string" ? broll.libraryClipId.trim() : "")
        .filter(Boolean),
    )].sort();
    const generatedVisualCount = brolls.filter((broll) => broll.source === "generated").length;
    const unboundVisualCount = brolls.filter((broll) =>
      broll.source !== "generated" &&
      !(typeof broll.libraryClipId === "string" && broll.libraryClipId.trim()),
    ).length;
    const authorizedAssetIds = [...new Set(line.assetIds.map((item) => item.trim()).filter(Boolean))].sort();
    const expectedTextHash = sha256(line.spokenText.replace(/\s+/g, " ").trim());
    const actualText = typeof segment?.text === "string"
      ? segment.text.replace(/\s+/g, " ").trim()
      : null;
    const actualTextHash = actualText === null ? null : sha256(actualText);
    const continuation = line.continuePreviousVisual === true;
    const requiredAuthoringAnchor = contract.authoringAnchors?.find((anchor) =>
      line.assetIds.includes(anchor.clipId)
    );
    const requiredAuthoringAnchorUsed = !requiredAuthoringAnchor ||
      actualAssetIds.includes(requiredAuthoringAnchor.clipId);
    const authorizedAssetsUsed = actualAssetIds.length > 0 &&
      actualAssetIds.every((assetId) => authorizedAssetIds.includes(assetId));
    const visualBindingValid = continuation
      ? brolls.length === 0
      : authorizedAssetIds.length > 0
        ? authorizedAssetsUsed && requiredAuthoringAnchorUsed &&
          generatedVisualCount === 0 && unboundVisualCount === 0
        : line.allowAiConcept === true && generatedVisualCount >= 1 &&
          actualAssetIds.length === 0 && unboundVisualCount === 0;
    const valid = actualTextHash === expectedTextHash && visualBindingValid;
    if (!valid) {
      issues.push(`Rendered line ${line.lineNumber} does not match its reserved visual contract.`);
    }
    if (!requiredAuthoringAnchorUsed) {
      issues.push(`Rendered line ${line.lineNumber} did not use its required authoring anchor clip.`);
    }
    return {
      lineNumber: line.lineNumber,
      spokenTextSha256: expectedTextHash,
      actualSpokenTextSha256: actualTextHash,
      expectation: line.expectation,
      slot: line.slot,
      authorizedAssetIds,
      actualAssetIds,
      generatedVisualCount,
      unboundVisualCount,
      allowAiConcept: line.allowAiConcept,
      continuePreviousVisual: continuation,
      valid,
    };
  });
  if (segmentsByLine.size !== contract.lines.length) {
    issues.push("Rendered segment count does not match the reserved visual contract.");
  }
  return {
    version: contract.version,
    companyId: selection.companyId,
    scriptSha256: contract.scriptSha256,
    contractDigest: exclusiveContractDigest(contract),
    bindingValid: issues.length === 0 && lines.every((line) => line.valid),
    issues: [...new Set(issues)],
    lines,
  };
}

/** Writes <final>.composition.json — the per-video composition audit that the
 * performance data loop joins against (videoId <-> what the video was made
 * of: broll kinds/timing, first brand appearance, AI/official/meme counts). */
export async function writeCompositionAudit(
  finalPath: string,
  props: CliRenderProps,
  companyId: string,
  variantId: string,
  selection?: CompositionSelection,
): Promise<CachedCompositionAudit & Record<string, unknown>> {
  const fps = (props as { fps?: number }).fps ?? 30;
  const segments = (props as { segments?: Array<Record<string, unknown>> }).segments ?? [];
  const rows: CompositionBrollRow[] = [];
  const counts: Record<string, number> = {};
  let firstBrandSec: number | null = null;
  let cursor = 0;
  for (const segment of segments) {
    const brolls = (segment.brolls as Array<Record<string, unknown>> | undefined)?.length
      ? (segment.brolls as Array<Record<string, unknown>>)
      : segment.broll
        ? [segment.broll as Record<string, unknown>]
        : [];
    for (const broll of brolls) {
      const attribution = String(broll.attributionSource ?? "");
      const title = String(broll.title ?? broll.query ?? "");
      const kind = broll.source === "generated"
        ? "ai"
        : /official|^try[a-z0-9]+$|_official$/i.test(attribution) || /official/i.test(title)
          ? "official"
          : /family_guy|meme/i.test(title)
            ? "meme"
            : /brand_reference/.test(attribution)
              ? "brand_reference"
              : "stock";
      const atSec = (cursor + Number(broll.startFrame ?? 0)) / fps;
      rows.push({
        atSec: Math.round(atSec * 10) / 10,
        holdSec: Math.round(((Number(broll.endFrame ?? 0) - Number(broll.startFrame ?? 0)) / fps) * 10) / 10,
        kind,
        source: attribution || String(broll.source ?? ""),
        title: title.slice(0, 80),
        url: String(broll.url ?? ""),
        libraryClipId: typeof broll.libraryClipId === "string" ? broll.libraryClipId : undefined,
        sourceManifest: typeof broll.sourceManifest === "string" ? broll.sourceManifest : undefined,
        rightsStatus: typeof broll.rightsStatus === "string" ? broll.rightsStatus : undefined,
        allowedUse: typeof broll.allowedUse === "string" ? broll.allowedUse : undefined,
        qaStatus: typeof broll.qaStatus === "string" ? broll.qaStatus : undefined,
        approvalBasis: typeof broll.approvalBasis === "string" ? broll.approvalBasis : undefined,
        sopSlotType: typeof broll.sopSlotType === "string" ? broll.sopSlotType : undefined,
        librarySlotTypes: Array.isArray(broll.librarySlotTypes)
          ? broll.librarySlotTypes.filter((role): role is string => typeof role === "string")
          : undefined,
      });
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (firstBrandSec === null && (kind === "official" || kind === "brand_reference")) {
        firstBrandSec = Math.round(atSec * 10) / 10;
      }
    }
    cursor += Number(segment.durationInFrames ?? 0);
  }
  // Spanning brolls (composition-level track, absolute frames).
  const spanning = (props as { spanningBrolls?: Array<Record<string, unknown>> }).spanningBrolls ?? [];
  for (const broll of spanning) {
    const attribution = String(broll.attributionSource ?? "");
    const title = String(broll.title ?? broll.query ?? "");
    const kind = /official|_official$/i.test(attribution) || /official/i.test(title) ? "official" : "ai";
    const atSec = Number(broll.startFrame ?? 0) / fps;
    rows.push({
      atSec: Math.round(atSec * 10) / 10,
      holdSec: Math.round(((Number(broll.endFrame ?? 0) - Number(broll.startFrame ?? 0)) / fps) * 10) / 10,
      kind: `${kind}-span`,
      source: attribution || String(broll.source ?? ""),
      title: `[spans 2 lines] ${title}`.slice(0, 80),
      url: String(broll.url ?? ""),
      libraryClipId: typeof broll.libraryClipId === "string" ? broll.libraryClipId : undefined,
      sourceManifest: typeof broll.sourceManifest === "string" ? broll.sourceManifest : undefined,
      rightsStatus: typeof broll.rightsStatus === "string" ? broll.rightsStatus : undefined,
      allowedUse: typeof broll.allowedUse === "string" ? broll.allowedUse : undefined,
      qaStatus: typeof broll.qaStatus === "string" ? broll.qaStatus : undefined,
      approvalBasis: typeof broll.approvalBasis === "string" ? broll.approvalBasis : undefined,
      sopSlotType: typeof broll.sopSlotType === "string" ? broll.sopSlotType : undefined,
      librarySlotTypes: Array.isArray(broll.librarySlotTypes)
        ? broll.librarySlotTypes.filter((role): role is string => typeof role === "string")
        : undefined,
    });
    counts[`${kind}-span`] = (counts[`${kind}-span`] ?? 0) + 1;
  }
  const density = computeBrollDensity(props as never);
  if (density.warnings.length > 0) {
    console.log(`    density QA: ${density.warnings.join("; ")}`);
  }
  const audit = {
    videoId: `${companyId}-${variantId}`,
    companyId,
    variantId,
    renderedAt: new Date().toISOString(),
    fileBytes: statSync(finalPath).size,
    durationSec: Math.round((cursor / fps) * 10) / 10,
    firstBrandSec,
    brollCounts: counts,
    mixDecision: validateExclusiveBrollMix(props),
    ...(selection
      ? { contractBinding: buildCompositionContractBindingAudit(props, selection) }
      : {}),
    density,
    brolls: rows,
  };
  await writeFile(`${finalPath}.composition.json`, JSON.stringify(audit, null, 2), "utf8");
  return audit;
}

async function deliverOutputs(
  deliverDir: string | undefined,
  finalPath: string,
  scopedId: string,
): Promise<void> {
  if (!deliverDir) {
    return;
  }
  await mkdir(deliverDir, { recursive: true });
  const base = path.basename(finalPath);
  await copyFile(finalPath, path.join(deliverDir, base));
  await copyFile(`${finalPath}.composition.json`, path.join(deliverDir, `${base}.composition.json`)).catch(() => {});
  const cover = path.join(path.dirname(finalPath), `${scopedId}-cover.png`);
  await copyFile(cover, path.join(deliverDir, `${scopedId}-cover.png`)).catch(() => {});
}

export async function muxFinalVideo(
  mutedVideoPath: string,
  wavPath: string,
  finalPath: string,
): Promise<void> {
  // Write to a temp name and rename: a crashed/interrupted mux must never
  // leave a >5MB partial file that isCachedRender would treat as done.
  const tempPath = `${finalPath}.muxing.mp4`;
  const result = await run("ffmpeg", [
    "-y",
    "-i",
    mutedVideoPath,
    "-i",
    wavPath,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-shortest",
    "-f",
    "mp4",
    tempPath,
  ]);
  if (result.code !== 0) {
    await unlink(tempPath).catch(() => {});
    throw new Error(`ffmpeg mux failed: ${result.stderr.slice(-400)}`);
  }
  await rename(tempPath, finalPath);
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

export function parseExclusiveRenderConcurrency(value: string | undefined): 1 {
  const raw = value ?? "1";
  if (!/^\d+$/.test(raw) || Number(raw) !== 1) {
    throw new Error(
      "--concurrency must be exactly 1 for Exclusive production on the current single 30 GiB VPS.",
    );
  }
  return 1;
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

function isCachedRender(finalPath: string): boolean {
  return existsSync(finalPath) && statSync(finalPath).size > MIN_FINAL_RENDER_BYTES;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function isTrustedCachedCompositionAudit(
  audit: CachedCompositionAudit | null,
  selection: CompositionSelection,
  readyToPost: boolean,
): boolean {
  const contract = selection.qualityContract;
  const binding = audit?.contractBinding;
  if (
    !readyToPost ||
    !contract ||
    !binding?.bindingValid ||
    audit?.mixDecision?.ok !== true ||
    Number(audit.mixDecision.generatedConceptCount ?? 0) < 1 ||
    Number(audit.mixDecision.galleryCount ?? 0) < 1 ||
    validateExclusiveVisualContractBinding(contract, selection.companyId, selection.script).length > 0 ||
    binding.version !== contract.version ||
    binding.companyId !== selection.companyId ||
    binding.scriptSha256 !== contract.scriptSha256 ||
    binding.contractDigest !== exclusiveContractDigest(contract) ||
    binding.lines.length !== contract.lines.length
  ) {
    return false;
  }
  return contract.lines.every((line, index) => {
    const stored = binding.lines[index];
    const spokenTextSha256 = sha256(line.spokenText.replace(/\s+/g, " ").trim());
    const authorizedAssetIds = [...new Set(line.assetIds.map((item) => item.trim()).filter(Boolean))].sort();
    const requiredAuthoringAnchor = contract.authoringAnchors?.find((anchor) =>
      line.assetIds.includes(anchor.clipId)
    );
    return !!stored && stored.valid && stored.lineNumber === line.lineNumber &&
      stored.spokenTextSha256 === spokenTextSha256 &&
      stored.actualSpokenTextSha256 === spokenTextSha256 &&
      stored.expectation === line.expectation && stored.slot === line.slot &&
      stored.allowAiConcept === line.allowAiConcept &&
      stored.continuePreviousVisual === (line.continuePreviousVisual === true) &&
      sameStrings(stored.authorizedAssetIds, authorizedAssetIds) &&
      (line.continuePreviousVisual === true
        ? stored.actualAssetIds.length === 0 && stored.generatedVisualCount === 0 && stored.unboundVisualCount === 0
        : authorizedAssetIds.length > 0
          ? stored.actualAssetIds.length > 0 &&
            stored.actualAssetIds.every((assetId) => authorizedAssetIds.includes(assetId)) &&
            (!requiredAuthoringAnchor || stored.actualAssetIds.includes(requiredAuthoringAnchor.clipId)) &&
            stored.generatedVisualCount === 0 && stored.unboundVisualCount === 0
          : line.allowAiConcept === true && stored.actualAssetIds.length === 0 &&
            stored.generatedVisualCount >= 1 && stored.unboundVisualCount === 0);
  });
}

async function readCompositionAudit(finalPath: string): Promise<CachedCompositionAudit | null> {
  try {
    return JSON.parse(await readFile(`${finalPath}.composition.json`, "utf8")) as CachedCompositionAudit;
  } catch {
    return null;
  }
}

async function readGateSidecar(finalPath: string): Promise<TwelveLabsGateReport | null> {
  try {
    return JSON.parse(await readFile(finalPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"), "utf8")) as TwelveLabsGateReport;
  } catch {
    return null;
  }
}

/** Move a non-publishable MP4 and its sidecars to names which neither the
 * inventory scanner nor the recursive artifact reconciler recognizes as a
 * final video. Keeping the bytes is useful for diagnosis, but they must never
 * look deliverable merely because a mux completed. */
export async function quarantineUnreadyRender(
  finalPath: string,
  reason: string,
  now = Date.now(),
): Promise<string | null> {
  const safeReason = reason.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "unready";
  const quarantinePath = `${finalPath}.quarantined-${safeReason}-${now}`;
  const moves: Array<[string, string]> = [
    [finalPath, quarantinePath],
    [`${finalPath}.composition.json`, `${quarantinePath}.composition.json`],
    [finalPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"), `${quarantinePath}.twelvelabs-qa.json`],
  ];
  let moved = false;
  for (const [source, target] of moves) {
    if (!existsSync(source)) continue;
    await rename(source, target);
    moved = true;
  }
  return moved ? quarantinePath : null;
}

type RepairChainSummary = {
  finalPublishCandidate?: string;
  finalDecision?: string;
  finalScore?: number;
  finalStopReason?: string;
};

async function runDapitalAutoRepair(params: {
  variantId: string;
  baseUrl: string;
  concurrency: number;
  repairRounds: number;
}): Promise<{ candidate?: string; score?: number; chainPath?: string; decision?: string; stopReason?: string }> {
  const result = await run(
    process.execPath,
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/repair-dapital-render.ts",
      `--variant=${params.variantId}`,
      `--max-rounds=${params.repairRounds}`,
      `--base-url=${params.baseUrl}`,
      `--concurrency=${params.concurrency}`,
      "--execute",
    ],
    { cwd: WEB_ROOT },
  );
  if (result.code !== 0) {
    throw new Error(`repair chain failed: ${(result.stderr || result.stdout).slice(-400)}`);
  }
  const chainPath = result.stdout.match(/repair chain:\s*(.+)/)?.[1]?.trim();
  if (!chainPath) {
    throw new Error(`repair chain did not report a summary path: ${result.stdout.slice(-400)}`);
  }
  const summary = JSON.parse(await readFile(chainPath, "utf8")) as RepairChainSummary;
  return {
    candidate: summary.finalPublishCandidate,
    score: summary.finalScore,
    chainPath,
    decision: summary.finalDecision,
    stopReason: summary.finalStopReason,
  };
}

async function main(): Promise<number> {
  const args = parseArgs();
  await loadEnvFiles(WEB_ROOT);
  if (args.gate) {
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
    const variantId = item.variantId;
    const scopedId = getCompanyScopedVariantId(args.company, variantId);
    const finalPath = generatedPaths.getGeneratedRenderPath(args.company, variantId);
    let publishVariantId = variantId;
    let publishScopedId = scopedId;
    let publishPath = finalPath;
    let repairCandidate: string | undefined;
    let repairScore: number | undefined;
    let repairChain: string | undefined;
    const selection: CompositionSelection = {
      companyId: args.company,
      script: item.script,
      qualityContract: item.qualityContract,
    };
    let contractAuthority: ExclusiveVisualContractAuthority | undefined;
    try {
      if (args.company === "dapital" || args.company === "cluely") {
        if (!item.qualityContract) {
          throw new Error("production workbook row has no valid visual quality contract");
        }
        const workbookIssues = validateExclusiveVisualContractBinding(
          item.qualityContract,
          args.company,
          item.script,
        );
        if (workbookIssues.length > 0) {
          throw new Error(`production workbook contract is invalid: ${workbookIssues.join(" ")}`);
        }
        // This request performs only deterministic script/inventory checks.
        // It cannot call TTS or AI media. The returned server contract, not
        // the workbook copy, becomes the sole render/cache/audit authority.
        contractAuthority = await requestExclusiveContractPreflight({
          url: `${args.baseUrl}/api/generate`,
          request: buildExclusiveGenerateRequest({
            companyId: args.company,
            variantId,
            item,
            scriptMode: args.scriptMode,
            preflightOnly: true,
          }),
          companyId: args.company,
          script: item.script,
        });
        selection.qualityContract = contractAuthority.contract;
      } else if (item.qualityContract) {
        const selectionIssues = validateExclusiveVisualContractBinding(
          item.qualityContract,
          args.company,
          item.script,
        );
        if (selectionIssues.length > 0) {
          throw new Error(`current selection contract is invalid: ${selectionIssues.join(" ")}`);
        }
      }
    } catch (error) {
      const message = `no-spend visual contract preflight failed: ${error instanceof Error ? error.message : error}`;
      console.error(`[${item.number}] failed ${variantId}: ${message}`);
      results.push({
        number: item.number,
        variantId,
        status: "failed",
        error: message.slice(0, 400),
      });
      await persistResults();
      continue;
    }
    const currentContractDigest = contractAuthority?.digest ??
      (selection.qualityContract ? exclusiveContractDigest(selection.qualityContract) : undefined);
    const cachedRenderExists = isCachedRender(finalPath);
    const cachedComposition = cachedRenderExists ? await readCompositionAudit(finalPath) : null;
    const cachedReport = cachedRenderExists ? await readGateSidecar(finalPath) : null;
    const cachedGate = artifactStore.evaluatePublishGate(cachedReport);
    let cachedAuthorityTrusted = true;
    if (cachedRenderExists && contractAuthority) {
      try {
        await requireExclusiveCachedAuthorityArtifacts({
          sidecarPath: generatedPaths.getGeneratedQualityContractPath(args.company, variantId),
          propsPath: generatedPaths.getGeneratedPropsPath(args.company, variantId),
          companyId: args.company,
          script: item.script,
          expectedDigest: contractAuthority.digest,
        });
      } catch (error) {
        cachedAuthorityTrusted = false;
        console.warn(
          `[${item.number}] ${variantId}: cached authority artifacts are untrusted: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (
      cachedRenderExists &&
      cachedAuthorityTrusted &&
      isTrustedCachedCompositionAudit(cachedComposition, selection, cachedGate.readyToPost)
    ) {
      artifactStore.upsertRenderArtifact({
        id: `exclusive:${args.company}:${variantId}`,
        variantId,
        companyId: args.company,
        pipeline: "exclusive",
        role: variantId.includes("-repair") ? "repair" : "render",
        batchId: `${args.company}:${path.basename(args.xlsxPath)}:${args.start}-${args.start + args.limit - 1}`,
        groupId: `exclusive:${args.company}`,
        title: item.angle || variantId,
        filePath: finalPath,
        qaStatus: cachedGate.status,
        gateScore: cachedGate.score ?? undefined,
        gateDecision: cachedReport?.decision,
        gateIssues: cachedReport?.issues ?? [],
        gateReportPath: cachedReport ? finalPath.replace(/\.mp4$/i, ".twelvelabs-qa.json") : undefined,
        readyToPost: cachedGate.readyToPost,
        repairRound: Number(/-repair(\d+)/.exec(variantId)?.[1] ?? 0),
        metadata: {
          workbook: args.xlsxPath,
          scriptNumber: item.number,
          angle: item.angle,
          contractDigest: currentContractDigest,
        },
      });
      console.log(`[${item.number}] ${variantId}: already rendered, qa=${cachedGate.status}, skip`);
      await deliverOutputs(args.deliverDir, finalPath, scopedId);
      results.push({
        number: item.number,
        variantId,
        status: "cached",
        gate: cachedReport?.decision,
        qaStatus: cachedGate.status,
        gateScore: cachedGate.score ?? undefined,
        publishReady: cachedGate.readyToPost,
        contractDigest: currentContractDigest,
        outputPath: finalPath,
      });
      await persistResults();
      continue;
    }
    // The final filename is stable across rerenders. Revoke any prior DB
    // authority before quarantining the old bytes or writing a replacement;
    // otherwise a new, still-unscored MP4 could temporarily inherit the old
    // row's ready status merely by appearing at the same path.
    artifactStore.invalidateRenderArtifactAuthorityByFilePath(finalPath);
    if (cachedRenderExists) {
      console.warn(
        `[${item.number}] ${variantId}: cached render is not publish-ready for the current selection contract; quarantining and regenerating`,
      );
      try {
        await quarantineUnreadyRender(finalPath, "stale-or-unready-cache");
      } catch (error) {
        const message = `failed to quarantine an untrusted cached render: ${error instanceof Error ? error.message : error}`;
        console.error(`[${item.number}] failed ${variantId}: ${message}`);
        results.push({
          number: item.number,
          variantId,
          status: "failed",
          error: message.slice(0, 400),
        });
        await persistResults();
        continue;
      }
    }
    const mutedPropsPath = path.join(workDir, `${scopedId}-muted.json`);
    const mutedVideoPath = path.join(workDir, `${scopedId}-muted.mp4`);
    const wavPath = path.join(workDir, `${scopedId}.wav`);
    try {
      console.log(`[${item.number}] generate ${variantId}: ${item.angle}`);
      let lastStage = "";
      // POST exactly once. Once the server accepts this request it may already
      // be spending on TTS/AI media; reconnecting with another POST after an
      // ambiguous socket failure can double-bill the same variant.
      const generateResponse = await readSseUntilDone<GenerateResponse>(
        `${args.baseUrl}/api/generate`,
        buildExclusiveGenerateRequest({
          companyId: args.company,
          variantId,
          item,
          scriptMode: args.scriptMode,
          authoritativeContractDigest: contractAuthority?.digest,
        }),
        (stage) => {
          if (stage !== lastStage) {
            console.log(`    ${stage}`);
            lastStage = stage;
          }
        },
      );

      if (contractAuthority) {
        const returnedAuthority = requireExclusiveContractAuthority(
          generateResponse.authoritativeQualityContract,
          args.company,
          item.script,
        );
        if (returnedAuthority.digest !== contractAuthority.digest) {
          throw new Error(
            `generation authority changed after preflight (${contractAuthority.digest} -> ${returnedAuthority.digest})`,
          );
        }
        await readExclusiveContractAuthoritySidecar({
          filePath: generatedPaths.getGeneratedQualityContractPath(args.company, variantId),
          companyId: args.company,
          script: item.script,
          expectedDigest: contractAuthority.digest,
        });
      }

      const propsPath = generatedPaths.getGeneratedPropsPath(args.company, variantId);
      const props = JSON.parse(await readFile(propsPath, "utf8")) as CliRenderProps;
      if (contractAuthority) {
        const propsAuthority = requireExclusiveContractAuthority(
          props.authoritativeQualityContract,
          args.company,
          item.script,
        );
        if (propsAuthority.digest !== contractAuthority.digest) {
          throw new Error(
            `persisted props authority does not match preflight (${contractAuthority.digest} -> ${propsAuthority.digest})`,
          );
        }
        selection.qualityContract = propsAuthority.contract;
      }
      const brollMix = validateExclusiveBrollMix(props);
      if (!brollMix.ok) {
        throw new Error(
          `exclusive quality preflight failed: ${brollMix.errors.join(" ")} ` +
          `(AI=${brollMix.generatedCount}, gallery=${brollMix.galleryCount})`,
        );
      }
      if (!(props as { openingFrameFile?: string }).openingFrameFile) {
        try {
          const { loadBrandPlaybook } = await import("@/lib/brandPlaybook");
          const playbook = loadBrandPlaybook(args.company);
          if (playbook?.openingFrameFile) {
            (props as { openingFrameFile?: string }).openingFrameFile = playbook.openingFrameFile;
          }
        } catch {
        }
      }
      await writeFile(
        mutedPropsPath,
        JSON.stringify(rewriteGeneratedAssetUrls(props, args.baseUrl)),
      );

      console.log(`[${item.number}] render ${variantId} (Remotion CLI, muted)`);
      await renderMutedWithRetry(mutedPropsPath, mutedVideoPath, args.concurrency);

      console.log(`[${item.number}] audio mix + mux ${variantId}`);
      await buildAudioWav(props, generatedPaths.GENERATED_DIR, wavPath);
      await muxFinalVideo(mutedVideoPath, wavPath, finalPath);

      if (coverSource) {
        await copyFile(
          coverSource,
          path.join(path.dirname(finalPath), `${scopedId}-cover.png`),
        );
      }

      // wavPath survives until after the gate — the neutral-background QA
      // variant below muxes the same audio track.
      for (const tempPath of [mutedPropsPath, mutedVideoPath]) {
        await unlink(tempPath).catch(() => {});
      }
      const compositionAudit = await writeCompositionAudit(
        finalPath,
        props,
        args.company,
        variantId,
        selection,
      );
      if (!compositionAudit.contractBinding?.bindingValid) {
        throw new Error(
          `rendered composition is not bound to the current selection contract: ${
            compositionAudit.contractBinding?.issues.join(" ") || "contract audit missing"
          }`,
        );
      }
      let gateDecision: string | undefined;
      let gateReport: TwelveLabsGateReport | undefined;
      if (args.gate) {
        // Judge a neutral-background variant instead of the delivered file:
        // Pegasus repeatedly misattributed gameplay background action to the
        // overlay panels (four failed rounds of prompt-only exemptions), and
        // the gate is instructed to ignore the background anyway. Same
        // panels/captions/characters/audio, flat fill behind, half scale.
        // Any failure here falls back to gating the delivered render.
        let gateVideoPath = finalPath;
        const qaPropsPath = path.join(workDir, `${scopedId}-qa-neutral.json`);
        const qaMutedPath = path.join(workDir, `${scopedId}-qa-neutral-muted.mp4`);
        const qaVideoPath = path.join(workDir, `${scopedId}-qa-neutral.mp4`);
        if (process.env.TWELVELABS_GATE_NEUTRAL_BG !== "0") {
          try {
            await writeFile(
              qaPropsPath,
              JSON.stringify({ ...rewriteGeneratedAssetUrls(props, args.baseUrl), qaNeutralBackground: true }),
            );
            await renderMutedWithRetry(qaPropsPath, qaMutedPath, args.concurrency, ["--scale=0.5"]);
            await muxFinalVideo(qaMutedPath, wavPath, qaVideoPath);
            gateVideoPath = qaVideoPath;
          } catch (error) {
            console.warn(`[${item.number}] neutral-bg QA render failed, gating the delivered file: ${error instanceof Error ? error.message.slice(0, 160) : error}`);
          }
        }
        try {
          const { runTwelveLabsFinalGate, evaluateTwelveLabsGate } = await import("@/lib/twelveLabsFinalGate");
          const report = await runTwelveLabsFinalGate({
            companyId: args.company as never,
            variantId,
            scope: "production",
            videoPath: gateVideoPath,
            inputProps: props as never,
          });
          gateReport = report as TwelveLabsGateReport;
          if (gateVideoPath !== finalPath) {
            // The gate names its sidecar by replacing `.mp4` with
            // `.twelvelabs-qa.json` (twelveLabsFinalGate.ts). The QA variant is
            // deleted below, so re-home the report beside the delivered file.
            const qaReport = gateVideoPath.replace(/\.mp4$/i, ".twelvelabs-qa.json");
            const finalReport = finalPath.replace(/\.mp4$/i, ".twelvelabs-qa.json");
            await copyFile(qaReport, finalReport);
          }
          if (gateReport.status !== "completed") {
            throw new Error(
              `Twelve Labs final QA did not complete (${gateReport.reason ?? gateReport.status}).`,
            );
          }
          gateDecision = gateReport.decision ?? gateReport.status;
          const verdict = evaluateTwelveLabsGate(report);
          for (const note of verdict.notes.slice(0, 2)) {
            console.log(`[${item.number}] ${note}`);
          }
          if (verdict.veto) {
            throw new Error(`Twelve Labs gate vetoed (confirmed fail): ${verdict.notes[0] ?? ""}`);
          }
        } catch (error) {
          // A completed mux is not a product. Any QA exception, outage,
          // malformed response or not_run state is a failed item; continuing
          // here used to publish unscored files and turn a red gate into a
          // green batch card.
          throw new Error(
            `Twelve Labs final QA failed closed: ${error instanceof Error ? error.message : error}`,
          );
        } finally {
          for (const tempPath of [
            qaPropsPath,
            qaMutedPath,
            qaVideoPath,
            qaVideoPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"),
          ]) {
            await unlink(tempPath).catch(() => {});
          }
        }
      }
      if (args.gate) {
        const persistedGateReport = await readGateSidecar(finalPath);
        if (!persistedGateReport || persistedGateReport.status !== "completed") {
          throw new Error("Twelve Labs final QA report was not persisted beside the render.");
        }
        gateReport = persistedGateReport;
      }
      const sourceGate = artifactStore.evaluatePublishGate(gateReport);
      artifactStore.upsertRenderArtifact({
        id: `exclusive:${args.company}:${variantId}`,
        variantId,
        companyId: args.company,
        pipeline: "exclusive",
        role: "render",
        batchId: `${args.company}:${path.basename(args.xlsxPath)}:${args.start}-${args.start + args.limit - 1}`,
        groupId: `exclusive:${args.company}`,
        title: item.angle || variantId,
        filePath: finalPath,
        qaStatus: sourceGate.status,
        gateScore: sourceGate.score ?? undefined,
        gateDecision: gateReport?.decision,
        gateIssues: gateReport?.issues ?? [],
        gateReportPath: gateReport ? finalPath.replace(/\.mp4$/i, ".twelvelabs-qa.json") : undefined,
        readyToPost: sourceGate.readyToPost,
        repairRound: 0,
        metadata: {
          workbook: args.xlsxPath,
          scriptNumber: item.number,
          angle: item.angle,
          contractDigest: currentContractDigest,
        },
      });
      if (
        args.autoRepairGate &&
        args.company === "dapital" &&
        args.gate &&
        !sourceGate.readyToPost
      ) {
        console.log(`[${item.number}] auto repair gate ${variantId}: decision=${gateReport?.decision ?? "missing"} score=${gateReport?.publishScore ?? "n/a"}`);
        const repair = await runDapitalAutoRepair({
          variantId,
          baseUrl: args.baseUrl,
          concurrency: args.concurrency,
          repairRounds: args.repairRounds,
        });
        repairCandidate = repair.candidate;
        repairScore = repair.score;
        repairChain = repair.chainPath;
        if (repairCandidate) {
          publishVariantId = repairCandidate;
          publishScopedId = getCompanyScopedVariantId(args.company, publishVariantId);
          publishPath = generatedPaths.getGeneratedRenderPath(args.company, publishVariantId);
          gateDecision = repair.decision ?? gateDecision;
          const repairedPropsPath = generatedPaths.getGeneratedPropsPath(args.company, publishVariantId);
          const repairedProps = JSON.parse(await readFile(repairedPropsPath, "utf8")) as CliRenderProps;
          if (contractAuthority) {
            await requireExclusiveCachedAuthorityArtifacts({
              sidecarPath: generatedPaths.getGeneratedQualityContractPath(args.company, publishVariantId),
              propsPath: repairedPropsPath,
              companyId: args.company,
              script: item.script,
              expectedDigest: contractAuthority.digest,
            });
            const repairAuthority = requireExclusiveContractAuthority(
              repairedProps.authoritativeQualityContract,
              args.company,
              item.script,
            );
            if (repairAuthority.digest !== contractAuthority.digest) {
              throw new Error(
                `repair authority does not match the source render (${contractAuthority.digest} -> ${repairAuthority.digest})`,
              );
            }
          }
          const repairCompositionAudit = await writeCompositionAudit(
            publishPath,
            repairedProps,
            args.company,
            publishVariantId,
            selection,
          );
          if (!repairCompositionAudit.contractBinding?.bindingValid) {
            throw new Error(
              `repair composition is not bound to the current selection contract: ${
                repairCompositionAudit.contractBinding?.issues.join(" ") || "contract audit missing"
              }`,
            );
          }
          console.log(
            `[${item.number}] auto repair accepted ${publishVariantId}: decision=${repair.decision ?? "n/a"} score=${repair.score ?? "n/a"}`,
          );
        } else {
          console.warn(`[${item.number}] auto repair produced no publish candidate; stop=${repair.stopReason ?? "unknown"}`);
        }
      }
      const publishReport = publishPath === finalPath ? gateReport ?? null : await readGateSidecar(publishPath);
      const publishGate = artifactStore.evaluatePublishGate(publishReport);
      artifactStore.upsertRenderArtifact({
        id: `exclusive:${args.company}:${publishVariantId}`,
        variantId: publishVariantId,
        companyId: args.company,
        pipeline: "exclusive",
        role: publishVariantId === variantId ? "render" : "repair",
        parentArtifactId: publishVariantId === variantId ? undefined : `exclusive:${args.company}:${variantId}`,
        batchId: `${args.company}:${path.basename(args.xlsxPath)}:${args.start}-${args.start + args.limit - 1}`,
        groupId: `exclusive:${args.company}`,
        title: item.angle || publishVariantId,
        filePath: publishPath,
        qaStatus: publishGate.status,
        gateScore: publishGate.score ?? undefined,
        gateDecision: publishReport?.decision,
        gateIssues: publishReport?.issues ?? [],
        gateReportPath: publishReport ? publishPath.replace(/\.mp4$/i, ".twelvelabs-qa.json") : undefined,
        readyToPost: publishGate.readyToPost,
        repairRound: Number(/-repair(\d+)/.exec(publishVariantId)?.[1] ?? 0),
        metadata: {
          workbook: args.xlsxPath,
          scriptNumber: item.number,
          angle: item.angle,
          contractDigest: currentContractDigest,
        },
      });
      if (publishGate.status !== "pass" || !publishGate.readyToPost) {
        await quarantineUnreadyRender(
          publishPath,
          `gate-${publishGate.status}-${publishReport?.decision ?? publishReport?.status ?? "missing"}`,
        );
        if (publishPath !== finalPath) {
          await quarantineUnreadyRender(
            finalPath,
            `source-gate-${sourceGate.status}-${gateReport?.decision ?? gateReport?.status ?? "missing"}`,
          );
        }
        throw new Error(
          `publish gate rejected ${publishVariantId}: ${publishGate.status}; ${publishGate.reasons.join(" ")}`,
        );
      }
      const publishComposition = await readCompositionAudit(publishPath);
      if (!isTrustedCachedCompositionAudit(publishComposition, selection, true)) {
        await quarantineUnreadyRender(publishPath, "composition-contract-mismatch");
        if (publishPath !== finalPath) {
          await quarantineUnreadyRender(finalPath, "source-not-publishable");
        }
        throw new Error(
          `publish candidate ${publishVariantId} does not match the current selection contract and cannot be delivered`,
        );
      }
      if (publishPath !== finalPath && !sourceGate.readyToPost) {
        await quarantineUnreadyRender(
          finalPath,
          `superseded-${sourceGate.status}-${gateReport?.decision ?? gateReport?.status ?? "missing"}`,
        );
      }
      if (publishVariantId !== variantId) {
        artifactStore.markArtifactSuperseded(`exclusive:${args.company}:${variantId}`, `exclusive:${args.company}:${publishVariantId}`);
      }
      await unlink(wavPath).catch(() => {});
      await deliverOutputs(args.deliverDir, publishPath, publishScopedId);
      console.log(`[${item.number}] done ${publishPath} (${statSync(publishPath).size} bytes)`);
      results.push({
        number: item.number,
        variantId: publishVariantId,
        status: "done",
        gate: gateDecision,
        repairCandidate,
        repairScore,
        repairChain,
        qaStatus: publishGate.status,
        gateScore: publishGate.score ?? undefined,
        publishReady: publishGate.readyToPost,
        contractDigest: currentContractDigest,
        outputPath: publishPath,
      });
      await persistResults();
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      // There is no automatic second POST. Preserve the failed render for
      // diagnosis under a non-inventory filename, then let a deliberate new
      // run decide whether another paid generation is warranted.
      for (const candidate of new Set([publishPath, finalPath])) {
        try {
          await quarantineUnreadyRender(candidate, "pipeline-failed");
        } catch (quarantineError) {
          message += ` Quarantine failed for ${candidate}: ${
            quarantineError instanceof Error ? quarantineError.message : quarantineError
          }`;
        }
      }
      console.error(`[${item.number}] failed ${variantId}: ${message.slice(0, 400)}`);
      results.push({
        number: item.number,
        variantId,
        status: "failed",
        contractDigest: currentContractDigest,
        error: message.slice(0, 400),
      });
      await persistResults();
    }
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
