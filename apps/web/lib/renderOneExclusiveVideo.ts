/**
 * renderOneExclusiveVideo — the single source of truth for rendering one
 * exclusive (dapital/cluely-class) video, extracted verbatim from the
 * per-video loop of scripts/cli-render-batch.ts (exclusive-queue rebuild,
 * architecture map §2.1).
 *
 * Both callers exercise this exact code path:
 *   - scripts/cli-render-batch.ts (legacy batch CLI) — passes its env-derived
 *     values so behavior stays bit-identical;
 *   - the resident exclusive queue worker — passes per-job values, a phase
 *     callback, the A2 spend-safety hooks, and a day-scoped batchKey.
 *
 * Order-sensitive invariants preserved from the CLI loop (map §2.1 a-h):
 *   (a) no-spend contract preflight before any paid POST;
 *   (b) exactly ONE generate POST per attempt, never retried;
 *   (c) invalidateRenderArtifactAuthorityByFilePath BEFORE quarantine or
 *       overwrite of finalPath;
 *   (d) props re-persisted before the muted-props write;
 *   (e) the WAV survives until after the neutral-bg gate;
 *   (f) mux writes a temp name then renames;
 *   (g) the Twelve Labs gate fails closed;
 *   (h) quarantine on every failure path.
 *
 * Pipeline behavior knobs are explicit inputs, never read from the
 * environment inside renderOneExclusiveVideo: speed mode, the neutral-bg
 * gate switch, and the generated/artifact worlds all arrive on the input
 * (map A10). Two deliberate env reads remain in exported helpers:
 *   - NARRATION_GAIN_DB_<SPEAKER> in buildAudioMixGraph — a host audio
 *     tuning knob, not a binding/gate decision;
 *   - the PARKOURFORGE_SKIP_FINAL_GATE fallback in
 *     isTrustedCachedCompositionAudit — dead inside this pipeline
 *     (selection.speedMode is always set here) and preserved verbatim only
 *     for external callers of the exported helper.
 * Temp/scratch files live under the caller's workDir, which must keep the
 * `cli-render-batch-` prefix so storage reaping and ps busy-patterns keep
 * matching (map A10).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { computeBrollDensity } from "./brollDensity";
import { narrationGainForText } from "./ctaAudio";
import { buildDapitalRenderQa, type DapitalRenderQaReport } from "./dapitalRenderQa";
import { type ExclusiveScriptRow } from "./exclusiveBatchWorkbook";
import { validateExclusiveBrollMix } from "./exclusiveBatchQuality";
import {
  buildVerifiedCompositionContractBindingAudit,
  expectedSpokenTextHashes,
  type CompositionContractBindingAudit,
  type CompositionSelection,
} from "./exclusiveCompositionBinding";
import {
  buildExclusiveMediaIntegrityAudit,
  verifyExclusiveMediaIntegrityAudit,
  type ExclusiveMediaIntegrityAudit,
} from "./exclusiveMediaIntegrity";
import { isExclusiveJobAbortedError, type ExclusiveJobPhase } from "./exclusiveJobTypes";
import { enqueueExclusiveTwelveLabsSample } from "./exclusiveTwelveLabsSampling";
import {
  exclusiveVisualContractDigest,
  isExclusiveVisualContractAuthority,
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContract,
  type ExclusiveVisualContractAuthority,
} from "./exclusiveVisualContract";
import {
  resolveIntegrationStyleHardAdId,
  type ActiveHardAdCandidate,
} from "./integrationStyle";
import { pickOpeningFrameFile } from "./openingDiversification";
import type { GenerateResponse, MainCompositionInputProps, TwelveLabsGateReport } from "./types";
import { getCompanyScopedVariantId } from "./variant";
import { internalWorkerProxyHeaders } from "./workerProxyAccess";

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

export function buildExclusiveGenerateRequest(params: {
  companyId: string;
  variantId: string;
  item: ExclusiveScriptRow;
  scriptMode: string;
  authoritativeContractDigest?: string;
  preflightOnly?: boolean;
  /** Topic-card §5 hard-ad gate input: the worker host's current hard-ad
   * list. Only supplied by the exclusive daemon when PARKOURFORGE_TOPIC_CARDS
   * is on; absent (legacy CLI, flag off) means no hardAdId is ever emitted. */
  activeHardAds?: readonly ActiveHardAdCandidate[];
}): Record<string, unknown> {
  // Topic-card design §5, the request-side hard-ad gate: hardAdId is set ONLY
  // when the job contract carries integrationStyle receipt|cameo|punchline
  // AND the company has an active, non-paused-brand hard ad. Style "none" and
  // every legacy contract (no integrationStyle field) resolve to null, which
  // keeps this request byte-identical to today — the exclusive lane has never
  // sent a hardAdId, so the worker-side append (_append_hard_ad_for_job /
  // _append_hard_ad_if_configured keyed on the job row's hard_ad_id) stays a
  // no-op exactly as before.
  const hardAdId = resolveIntegrationStyleHardAdId({
    companyId: params.companyId,
    integrationStyle: params.item.qualityContract?.integrationStyle,
    hardAds: params.activeHardAds,
  });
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
    ...(hardAdId ? { hardAdId } : {}),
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

const MIN_FINAL_RENDER_BYTES = 5_000_000;
const SSE_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const RENDER_ATTEMPTS = 2;
const MONO_48K =
  "aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(WEB_ROOT, "public");
const OPENING_FRAME_DIR = path.join(PUBLIC_DIR, "assets", "opening-frame");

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
      // Fish's Peter reference synthesizes ~9dB quieter than Stewie (measured
      // 2026-07-20: peter mean -30.8dB vs stewie -21.5dB, peaks -13.5 vs -4).
      // Equalize per speaker; env-tunable without a deploy.
      const speaker = String(segment.speaker ?? "").toLowerCase();
      const speakerGainDb = Number(
        process.env[`NARRATION_GAIN_DB_${speaker.toUpperCase()}`] ??
        (speaker === "peter" ? 8 : 0),
      );
      const gain = narrationGainForText(segment.text);
      const volumeParts = [
        Number.isFinite(speakerGainDb) && Math.abs(speakerGainDb) > 1e-6 ? `volume=${speakerGainDb.toFixed(1)}dB` : "",
        Math.abs(gain - 1) > 1e-6 ? `volume=${gain.toFixed(3)}` : "",
      ].filter(Boolean);
      const volume = volumeParts.length > 0 ? `,${volumeParts.join(",")}` : "";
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

export function run(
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

export type CachedCompositionAudit = {
  mixDecision?: {
    ok?: boolean;
    generatedConceptCount?: number;
    galleryCount?: number;
  };
  contractBinding?: CompositionContractBindingAudit;
  deterministicQa?: DapitalRenderQaReport;
  mediaIntegrity?: ExclusiveMediaIntegrityAudit;
  speedDeterministicReady?: boolean;
};

export function requireExclusiveDeterministicRenderQa(
  props: CliRenderProps,
): DapitalRenderQaReport {
  const report = buildDapitalRenderQa(props);
  const errors = report.issues.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new Error(
      `deterministic render QA failed before render: ${errors
        .map((issue) => `line ${issue.lineNumber}: ${issue.message}`)
        .join(" ")}`,
    );
  }
  return report;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function exclusiveContractDigest(contract: ExclusiveVisualContract): string {
  return exclusiveVisualContractDigest(contract);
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
  const contractBinding = selection
    ? await buildVerifiedCompositionContractBindingAudit(props, selection)
    : undefined;
  const deterministicQa = buildDapitalRenderQa(props);
  const contractDigest = selection?.qualityContract
    ? exclusiveContractDigest(selection.qualityContract)
    : "";
  const mediaIntegrity = selection?.qualityContract
      ? await buildExclusiveMediaIntegrityAudit({
        finalPath,
        props,
        variantId,
        contractDigest,
      })
    : undefined;
  const mixDecision = validateExclusiveBrollMix(props);
  const speedDeterministicReady = Boolean(
    contractBinding?.bindingValid &&
    mixDecision.ok &&
    deterministicQa.issues.every((issue) => issue.severity !== "error") &&
    mediaIntegrity?.valid,
  );
  const audit = {
    videoId: `${companyId}-${variantId}`,
    companyId,
    variantId,
    renderedAt: new Date().toISOString(),
    fileBytes: statSync(finalPath).size,
    durationSec: Math.round((cursor / fps) * 10) / 10,
    firstBrandSec,
    brollCounts: counts,
    mixDecision,
    ...(contractBinding ? { contractBinding } : {}),
    deterministicQa,
    ...(mediaIntegrity ? { mediaIntegrity } : {}),
    speedDeterministicReady,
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
    // Front-load the moov atom: browser previews and platform uploads need
    // metadata before the file body, or a 60MB render buffers forever.
    "-movflags",
    "+faststart",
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

export function isCachedRender(finalPath: string): boolean {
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
    validateExclusiveVisualContractBinding(contract, selection.companyId, selection.script).length > 0 ||
    binding.version !== contract.version ||
    binding.companyId !== selection.companyId ||
    binding.scriptSha256 !== contract.scriptSha256 ||
    binding.contractDigest !== exclusiveContractDigest(contract) ||
    binding.lines.length !== contract.lines.length
  ) {
    return false;
  }
  // Mirror the binding audit's operator speed mode: renders may carry the
  // caption-normalized text form, and ai-concept lines may be covered by a
  // library clip or stay empty. Re-verifying with the strict rules here
  // while the audit accepted the render quarantined every speed-mode
  // delivery ("composition-contract-mismatch" on all rows).
  // The env fallback is dead inside renderOneExclusiveVideo — the pipeline
  // always sets selection.speedMode from its explicit input (map A10). It is
  // kept verbatim for external callers of this exported helper that pass a
  // selection without speedMode.
  const speedMode = selection.speedMode ??
    process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1";
  return contract.lines.every((line, index) => {
    const stored = binding.lines[index];
    const spokenTextSha256 = sha256(line.spokenText.replace(/\s+/g, " ").trim());
    const acceptableTextHashes = expectedSpokenTextHashes(line.spokenText);
    const authorizedAssetIds = [...new Set(line.assetIds.map((item) => item.trim()).filter(Boolean))].sort();
    return !!stored && stored.valid && stored.lineNumber === line.lineNumber &&
      stored.spokenTextSha256 === spokenTextSha256 &&
      typeof stored.actualSpokenTextSha256 === "string" &&
      acceptableTextHashes.has(stored.actualSpokenTextSha256) &&
      stored.expectation === line.expectation && stored.slot === line.slot &&
      stored.allowAiConcept === line.allowAiConcept &&
      stored.continuePreviousVisual === (line.continuePreviousVisual === true) &&
      sameStrings(stored.authorizedAssetIds, authorizedAssetIds) &&
      (line.continuePreviousVisual === true
        ? (stored.generatedVisualCount === 0 && stored.unboundVisualCount === 0 &&
          (stored.actualAssetIds.length === 0 || speedMode))
        : authorizedAssetIds.length > 0
          ? stored.actualAssetIds.length > 0 &&
            stored.actualAssetIds.every((assetId) => authorizedAssetIds.includes(assetId)) &&
            stored.generatedVisualCount === 0 && stored.unboundVisualCount === 0
          : line.allowAiConcept === true && (speedMode
            ? stored.unboundVisualCount === 0
            : stored.actualAssetIds.length === 0 &&
              stored.generatedVisualCount >= 1 && stored.unboundVisualCount === 0));
  });
}

export async function isTrustedCachedCompositionAuditWithMedia(params: {
  audit: CachedCompositionAudit | null;
  selection: CompositionSelection;
  readyToPost: boolean;
  speedMode: boolean;
  variantId: string;
  finalPath: string;
  props: CliRenderProps;
}): Promise<boolean> {
  const { audit, selection, readyToPost, speedMode, variantId, finalPath, props } = params;
  const deterministicAuthority = readyToPost || (
    speedMode &&
    audit?.speedDeterministicReady === true &&
    audit.deterministicQa?.issues.every((issue) => issue.severity !== "error") === true
  );
  if (!isTrustedCachedCompositionAudit(audit, selection, deterministicAuthority)) {
    return false;
  }
  const verifiedBinding = await buildVerifiedCompositionContractBindingAudit(props, selection);
  if (!verifiedBinding?.bindingValid) {
    return false;
  }
  const contract = selection.qualityContract;
  if (!contract) return false;
  return verifyExclusiveMediaIntegrityAudit({
    expected: audit?.mediaIntegrity,
    finalPath,
    props,
    variantId,
    contractDigest: exclusiveContractDigest(contract),
  });
}

function twelveLabsSampleFamilyKey(
  props: CliRenderProps,
  selection: CompositionSelection,
): string {
  // referenceId is row-scoped (G01, G02, ...), so using it as a family would
  // classify every script as a brand-new family and sample almost 100%.
  // Script mode + the visual-plan version is the stable family authority
  // available in persisted render inputs.
  return [
    props.scriptMode ?? "unclassified",
    selection.qualityContract?.authoringPlanVersion ?? "unversioned",
  ].join(":");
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
  company: string;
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
      `--company=${params.company}`,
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

// --- The extracted per-video job. ---

/** Structural port of lib/generatedPaths — injected AFTER the caller has run
 * loadEnvFiles, because GENERATED_DIR is resolved from process.env at module
 * load and the server's world must win over the compiled-in default. */
export type ExclusiveGeneratedPathsPort = Pick<
  typeof import("./generatedPaths"),
  | "GENERATED_DIR"
  | "getGeneratedRenderPath"
  | "getGeneratedPropsPath"
  | "getGeneratedQualityContractPath"
>;

/** Structural port of lib/renderArtifactStore — injected for the same
 * env-then-import reason as ExclusiveGeneratedPathsPort. */
export type ExclusiveArtifactStorePort = Pick<
  typeof import("./renderArtifactStore"),
  | "evaluatePublishGate"
  | "upsertRenderArtifact"
  | "invalidateRenderArtifactAuthorityByFilePath"
  | "markArtifactSuperseded"
>;

/** Q3 job-phase vocabulary, pinned to the shared queue contract
 * (lib/exclusiveJobTypes.ts EXCLUSIVE_JOB_PHASES — the render module must not
 * invent new phase strings). The function narrates the phases it owns;
 * "Waiting for slot" / "Worker claimed" / "Script authoring" belong to the
 * worker before it calls in here. Failure has no phase — the returned
 * BatchResult carries the error and the queue owns the FAILED state. */
export type ExclusiveRenderPhase = ExclusiveJobPhase;

export type ExclusiveRenderJobInput = {
  companyId: string;
  /** Script row (number/angle/script/qualityContract). The admission-ticket
   * contract only; the server preflight authority replaces it. */
  item: ExclusiveScriptRow;
  /** Final output id, already fanned out by the caller when applicable. */
  variantId: string;
  /** Opaque caller string stamped as the artifact batchId and the Twelve Labs
   * sampling batchKey (map Q5: the worker passes a day-scoped key, the legacy
   * CLI passes its workbook-slice id — unchanged behavior). */
  batchKey: string;
  /** Scratch dir for muted props/video, WAV, and QA variants. Callers must
   * create it with the `cli-render-batch-` temp prefix (map A10). */
  workDir: string;
  baseUrl: string;
  scriptMode: string;
  /** Remotion browser workers, already clamped 1-4 by the caller. */
  concurrency: number;
  /** false only for --no-gate diagnostics: renders quarantine and fail. */
  gate: boolean;
  /** Operator speed mode (--skip-final-gate / PARKOURFORGE_SKIP_FINAL_GATE).
   * Explicit per job — never read from process.env here (map A10, §4.4). */
  speedMode: boolean;
  /** TWELVELABS_GATE_NEUTRAL_BG !== "0", resolved by the caller. */
  gateNeutralBackground: boolean;
  autoRepairGate: boolean;
  /** Bounded repair budget; production policy hard-caps this at 1. */
  repairRounds: number;
  deliverDir?: string;
  /** Resolved cover PNG path, or null/undefined to skip covers. */
  coverSource?: string | null;
  /** PARKOURFORGE_DIVERSIFY_OPENING=1, resolved by the caller (map A10 — no
   * env reads in here). When set: the opening frame is a seeded pool pick
   * (fnv1a64(variantId), auto-attribution design §1.1) and coverSource is
   * overridden to the picked file so `<scopedId>-cover.png` == frame 0.
   * Absent/false = legacy byte-identical behavior. */
  diversifyOpening?: boolean;
  /** Recorded verbatim as artifact metadata.workbook (legacy --xlsx path;
   * workers may pass a job reference or leave it undefined). */
  workbookPath?: string;
  /** Topic-card §5: the worker host's hard-ad list, supplied by the exclusive
   * daemon only when PARKOURFORGE_TOPIC_CARDS is on so the generate request
   * can carry hardAdId for contracts whose integrationStyle allows an ad.
   * Absent (legacy CLI, flag off) = no hardAdId — byte-identical requests. */
  activeHardAds?: readonly ActiveHardAdCandidate[];
  generatedPaths: ExclusiveGeneratedPathsPort;
  artifactStore: ExclusiveArtifactStorePort;
  /** Phase/progress narration, awaited at each phase edge. Progress is a
   * monotonic 0-100 estimate; `detail` carries the raw SSE stage string.
   * Ordinary exceptions are swallowed (narration must never alter the render
   * outcome), but ExclusiveJobAbortedError propagates untouched WITHOUT the
   * quarantine-fail path: the queue paused/stopped the job and owns its
   * terminal state (A4), and paid artifacts must stay in place for the A2.3
   * resume entry. */
  onPhase?: (phase: ExclusiveRenderPhase, progress: number, detail?: string) => void | Promise<void>;
  /** A2.1 spend-safety hook: awaited immediately before the single generate
   * POST so the worker can persist a durable generate_post_intent marker.
   * The legacy CLI passes undefined. A rejection here fails the item before
   * any paid spend. */
  preGeneratePost?: () => Promise<void>;
  /** A2.3 resume entry. When present with generatePostSent=true, this attempt
   * must never issue another generate POST: a fully-trusted cache
   * short-circuits as usual; paid artifacts that verify (digest-bound sidecar
   * + props + >5MB final render, plus resolvable narration audio when the
   * neutral-bg gate would rebuild the WAV) but lack a completed gate sidecar
   * re-run the free gates from disk; anything else fails closed for human
   * retry. generatePostSent=false means the marker was never written, so the
   * POST was never sent and the fresh path may proceed. */
  resumeHints?: { generatePostSent: boolean };
};

export async function renderOneExclusiveVideo(
  input: ExclusiveRenderJobInput,
): Promise<BatchResult> {
  const {
    companyId,
    item,
    variantId,
    batchKey,
    workDir,
    baseUrl,
    scriptMode,
    concurrency,
    speedMode,
    generatedPaths,
    artifactStore,
    coverSource,
  } = input;
  const phase = async (
    name: ExclusiveRenderPhase,
    progress: number,
    detail?: string,
  ): Promise<void> => {
    if (!input.onPhase) return;
    try {
      await input.onPhase(name, progress, detail);
    } catch (error) {
      // A rejected progress post is the queue's stop/pause signal (A4): let
      // it unwind the job. Anything else is narration noise and must never
      // alter the render outcome.
      if (isExclusiveJobAbortedError(error)) throw error;
    }
  };
  const scopedId = getCompanyScopedVariantId(companyId, variantId);
  const finalPath = generatedPaths.getGeneratedRenderPath(companyId, variantId);
  let publishVariantId = variantId;
  let publishScopedId = scopedId;
  let publishPath = finalPath;
  let repairCandidate: string | undefined;
  let repairScore: number | undefined;
  let repairChain: string | undefined;
  const selection: CompositionSelection = {
    companyId,
    script: item.script,
    qualityContract: item.qualityContract,
    speedMode,
  };
  let contractAuthority: ExclusiveVisualContractAuthority | undefined;
  await phase("Contract preflight", 2);
  try {
    if (companyId === "dapital" || companyId === "cluely") {
      if (!item.qualityContract) {
        throw new Error("production workbook row has no valid visual quality contract");
      }
      const workbookIssues = validateExclusiveVisualContractBinding(
        item.qualityContract,
        companyId,
        item.script,
      );
      if (workbookIssues.length > 0) {
        throw new Error(`production workbook contract is invalid: ${workbookIssues.join(" ")}`);
      }
      // This request performs only deterministic script/inventory checks.
      // It cannot call TTS or AI media. The returned server contract, not
      // the workbook copy, becomes the sole render/cache/audit authority.
      contractAuthority = await requestExclusiveContractPreflight({
        url: `${baseUrl}/api/generate`,
        request: buildExclusiveGenerateRequest({
          companyId,
          variantId,
          item,
          scriptMode,
          preflightOnly: true,
          ...(input.activeHardAds ? { activeHardAds: input.activeHardAds } : {}),
        }),
        companyId,
        script: item.script,
      });
      selection.qualityContract = contractAuthority.contract;
    } else if (item.qualityContract) {
      const selectionIssues = validateExclusiveVisualContractBinding(
        item.qualityContract,
        companyId,
        item.script,
      );
      if (selectionIssues.length > 0) {
        throw new Error(`current selection contract is invalid: ${selectionIssues.join(" ")}`);
      }
    }
  } catch (error) {
    const message = `no-spend visual contract preflight failed: ${error instanceof Error ? error.message : error}`;
    console.error(`[${item.number}] failed ${variantId}: ${message}`);
    return {
      number: item.number,
      variantId,
      status: "failed",
      error: message.slice(0, 400),
    };
  }
  const currentContractDigest = contractAuthority?.digest ??
    (selection.qualityContract ? exclusiveContractDigest(selection.qualityContract) : undefined);
  const cachedRenderExists = isCachedRender(finalPath);
  const cachedComposition = cachedRenderExists ? await readCompositionAudit(finalPath) : null;
  const cachedReport = cachedRenderExists ? await readGateSidecar(finalPath) : null;
  const cachedGate = artifactStore.evaluatePublishGate(cachedReport);
  const cachedPropsPath = generatedPaths.getGeneratedPropsPath(companyId, variantId);
  let cachedProps: CliRenderProps | null = null;
  if (cachedRenderExists) {
    try {
      cachedProps = JSON.parse(await readFile(cachedPropsPath, "utf8")) as CliRenderProps;
    } catch {
      cachedProps = null;
    }
  }
  let cachedAuthorityTrusted = true;
  if (cachedRenderExists && contractAuthority) {
    try {
      await requireExclusiveCachedAuthorityArtifacts({
        sidecarPath: generatedPaths.getGeneratedQualityContractPath(companyId, variantId),
        propsPath: generatedPaths.getGeneratedPropsPath(companyId, variantId),
        companyId,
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
    cachedProps &&
    await isTrustedCachedCompositionAuditWithMedia({
      audit: cachedComposition,
      selection,
      readyToPost: cachedGate.readyToPost,
      speedMode,
      variantId,
      finalPath,
      props: cachedProps,
    })
  ) {
    if (speedMode && cachedComposition?.mediaIntegrity?.finalVideo.sha256) {
      try {
        const sample = await enqueueExclusiveTwelveLabsSample({
          companyId,
          variantId,
          scriptNumber: item.number,
          familyKey: twelveLabsSampleFamilyKey(cachedProps, selection),
          batchKey,
          videoPath: finalPath,
          videoSha256: cachedComposition.mediaIntegrity.finalVideo.sha256,
          compositionSidecarPath: `${finalPath}.composition.json`,
        });
        if (sample.enqueued) {
          console.log(`[${item.number}] queued non-blocking Twelve Labs ${sample.reason} sample`);
        }
      } catch (error) {
        console.warn(
          `[${item.number}] non-blocking Twelve Labs sample enqueue failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    artifactStore.upsertRenderArtifact({
      id: `exclusive:${companyId}:${variantId}`,
      variantId,
      companyId,
      pipeline: "exclusive",
      role: variantId.includes("-repair") ? "repair" : "render",
      batchId: batchKey,
      groupId: `exclusive:${companyId}`,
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
        workbook: input.workbookPath,
        scriptNumber: item.number,
        angle: item.angle,
        contractDigest: currentContractDigest,
      },
    });
    console.log(`[${item.number}] ${variantId}: already rendered, qa=${cachedGate.status}, skip`);
    await deliverOutputs(input.deliverDir, finalPath, scopedId);
    await phase(speedMode ? "Delivered unscored" : "Ready to post", 100);
    return {
      number: item.number,
      variantId,
      status: "cached",
      gate: cachedReport?.decision,
      qaStatus: cachedGate.status,
      gateScore: cachedGate.score ?? undefined,
      publishReady: cachedGate.readyToPost,
      contractDigest: currentContractDigest,
      outputPath: finalPath,
    };
  }
  // A2 spend-safety fork: when the caller says a generate POST was already
  // sent for this attempt (durable generate_post_intent marker), this call
  // must never spend again. Either the paid artifacts verify well enough to
  // re-run the FREE gates from disk, or the item fails closed for a human
  // retry (which is a fresh attempt = deliberate new spend).
  const spendMarkerPresent = input.resumeHints?.generatePostSent === true;
  let resumeFreeGates = false;
  if (spendMarkerPresent) {
    const gateSidecarDecided = cachedReport?.status === "completed";
    // The free-gate rerun rebuilds the WAV for the neutral-bg QA variant from
    // the narration files under GENERATED_DIR, and resolveAudioMixSources
    // substitutes anullsrc silence for any missing file with only a
    // console.warn (the map A10 QA-invisible hazard). A resume after
    // narration cleanup would therefore gate a silent variant: a veto
    // quarantines a fully-paid, likely-good render, and a pass ships a
    // verdict judged on the wrong audio. Verify the sources up front and
    // fail closed instead — but only when this attempt would actually
    // rebuild the WAV (gateNeutralBackground off gates the delivered file,
    // whose audio is already muxed in).
    const wavRebuildNeeded = Boolean(input.gate && !speedMode && input.gateNeutralBackground);
    let narrationSourcesMissing = false;
    if (wavRebuildNeeded && cachedProps && !gateSidecarDecided) {
      const { narrationPaths } = resolveAudioMixSources(cachedProps, generatedPaths.GENERATED_DIR);
      narrationSourcesMissing = cachedProps.segments.some(
        (segment, index) => Boolean(segment.audioUrl) && narrationPaths[index] === null,
      );
    }
    if (
      cachedRenderExists &&
      cachedAuthorityTrusted &&
      cachedProps &&
      contractAuthority &&
      !gateSidecarDecided &&
      !narrationSourcesMissing
    ) {
      resumeFreeGates = true;
    } else {
      const reason = !cachedRenderExists
        ? "no completed render was persisted"
        : !cachedAuthorityTrusted || !cachedProps
          ? "the persisted render artifacts are not digest-bound to the current authority"
          : gateSidecarDecided
            ? `the persisted gate verdict (${cachedGate.status}) is not deliverable for the current selection`
            : narrationSourcesMissing
              ? "the narration audio needed to rebuild the QA gate WAV is missing (the mixer would substitute silence)"
              : "the persisted artifacts cannot be re-verified";
      const message =
        `resume refused a second paid generation: the generate POST was already sent for this attempt and ${reason}; ` +
        `human retry required (a new attempt is a deliberate new spend)`;
      artifactStore.invalidateRenderArtifactAuthorityByFilePath(finalPath);
      if (cachedRenderExists) {
        try {
          await quarantineUnreadyRender(finalPath, "resume-untrusted-paid-artifacts");
        } catch (quarantineError) {
          console.error(
            `[${item.number}] ${variantId}: quarantine failed during resume fail-closed: ${
              quarantineError instanceof Error ? quarantineError.message : quarantineError
            }`,
          );
        }
      }
      console.error(`[${item.number}] failed ${variantId}: ${message}`);
      return {
        number: item.number,
        variantId,
        status: "failed",
        contractDigest: currentContractDigest,
        error: message.slice(0, 400),
      };
    }
  }
  // The final filename is stable across rerenders. Revoke any prior DB
  // authority before quarantining the old bytes or writing a replacement;
  // otherwise a new, still-unscored MP4 could temporarily inherit the old
  // row's ready status merely by appearing at the same path.
  artifactStore.invalidateRenderArtifactAuthorityByFilePath(finalPath);
  if (cachedRenderExists && !resumeFreeGates) {
    console.warn(
      `[${item.number}] ${variantId}: cached render is not publish-ready for the current selection contract; quarantining and regenerating`,
    );
    try {
      await quarantineUnreadyRender(finalPath, "stale-or-unready-cache");
    } catch (error) {
      const message = `failed to quarantine an untrusted cached render: ${error instanceof Error ? error.message : error}`;
      console.error(`[${item.number}] failed ${variantId}: ${message}`);
      return {
        number: item.number,
        variantId,
        status: "failed",
        error: message.slice(0, 400),
      };
    }
  }
  const mutedPropsPath = path.join(workDir, `${scopedId}-muted.json`);
  const mutedVideoPath = path.join(workDir, `${scopedId}-muted.mp4`);
  const wavPath = path.join(workDir, `${scopedId}.wav`);
  try {
    if (!resumeFreeGates) {
      console.log(`[${item.number}] generate ${variantId}: ${item.angle}`);
      await phase("Generating media", 5);
      // A2.1: let the worker persist its durable spend marker before the one
      // paid request leaves this process. The legacy CLI passes undefined.
      if (input.preGeneratePost) {
        await input.preGeneratePost();
      }
      let lastStage = "";
      let generateProgress = 5;
      // POST exactly once. Once the server accepts this request it may already
      // be spending on TTS/AI media; reconnecting with another POST after an
      // ambiguous socket failure can double-bill the same variant.
      const generateResponse = await readSseUntilDone<GenerateResponse>(
        `${baseUrl}/api/generate`,
        buildExclusiveGenerateRequest({
          companyId,
          variantId,
          item,
          scriptMode,
          authoritativeContractDigest: contractAuthority?.digest,
          ...(input.activeHardAds ? { activeHardAds: input.activeHardAds } : {}),
        }),
        (stage) => {
          if (stage !== lastStage) {
            console.log(`    ${stage}`);
            lastStage = stage;
            generateProgress = Math.min(55, generateProgress + 2);
            // Sync SSE callback: fire-and-forget. Even a queue abort is
            // swallowed here — the POST is already in flight and must run to
            // its outcome; the next awaited phase edge re-surfaces the abort.
            void phase("Generating media", generateProgress, stage).catch(() => {});
          }
        },
      );

      if (contractAuthority) {
        const returnedAuthority = requireExclusiveContractAuthority(
          generateResponse.authoritativeQualityContract,
          companyId,
          item.script,
        );
        if (returnedAuthority.digest !== contractAuthority.digest) {
          throw new Error(
            `generation authority changed after preflight (${contractAuthority.digest} -> ${returnedAuthority.digest})`,
          );
        }
        await readExclusiveContractAuthoritySidecar({
          filePath: generatedPaths.getGeneratedQualityContractPath(companyId, variantId),
          companyId,
          script: item.script,
          expectedDigest: contractAuthority.digest,
        });
      }
    } else {
      console.log(
        `[${item.number}] resume ${variantId}: re-running free gates on persisted paid artifacts (no new generate POST)`,
      );
    }

    const propsPath = generatedPaths.getGeneratedPropsPath(companyId, variantId);
    const props = JSON.parse(await readFile(propsPath, "utf8")) as CliRenderProps;
    if (contractAuthority) {
      const propsAuthority = requireExclusiveContractAuthority(
        props.authoritativeQualityContract,
        companyId,
        item.script,
      );
      if (propsAuthority.digest !== contractAuthority.digest) {
        throw new Error(
          `persisted props authority does not match preflight (${contractAuthority.digest} -> ${propsAuthority.digest})`,
        );
      }
      selection.qualityContract = propsAuthority.contract;
    }
    const preRenderContractBinding = await buildVerifiedCompositionContractBindingAudit(props, selection);
    if (!preRenderContractBinding?.bindingValid) {
      throw new Error(
        `generated composition is not bound to the current selection contract before render: ${
          preRenderContractBinding?.issues.join(" ") || "contract audit missing"
        }`,
      );
    }
    const brollMix = validateExclusiveBrollMix(props);
    if (!brollMix.ok) {
      throw new Error(
        `exclusive quality preflight failed: ${brollMix.errors.join(" ")} ` +
        `(AI=${brollMix.generatedCount}, gallery=${brollMix.galleryCount})`,
      );
    }
    const deterministicQa = requireExclusiveDeterministicRenderQa(props);
    for (const warning of deterministicQa.issues.filter((issue) => issue.severity === "warning")) {
      console.warn(
        `[${item.number}] deterministic QA warning line ${warning.lineNumber}: ${warning.message}`,
      );
    }
    // The playbook openingFrameFile is resolved BEFORE any fill so the
    // diversify pick below can distinguish "props already carried a file"
    // (resume pin / explicit caller value) from "the playbook default would
    // fill it". Passing the playbook fill into the pick as a pin was the bug
    // that made the seeded pool permanently dead (openingFrameFile is a
    // REQUIRED playbook key, so the pool always collapsed to one file).
    const propsWithOpening = props as { openingFrameFile?: string; diversifyOpening?: boolean };
    const explicitOpeningFrame = propsWithOpening.openingFrameFile ?? null;
    let playbookOpeningFrame: string | null = null;
    let playbookOpeningPinned = false;
    if (!explicitOpeningFrame) {
      try {
        const { loadBrandPlaybook } = await import("@/lib/brandPlaybook");
        const playbook = loadBrandPlaybook(companyId);
        playbookOpeningFrame = playbook?.openingFrameFile ?? null;
        playbookOpeningPinned = playbook?.openingFramePinned === true;
      } catch {
      }
    }
    // PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1.1): seeded
    // opening-frame pool pick, deterministic per variantId (idempotent on
    // resume — the persisted pick pins, so a pool change between attempts can
    // never desync the cover from the already-rendered frame 0). The cover
    // MUST follow the pick here, not in the callers' env defaults, so the
    // delivered `<scopedId>-cover.png` always equals the composition's frame 0.
    let effectiveCoverSource = coverSource;
    if (input.diversifyOpening) {
      const pickedOpeningFrame = pickOpeningFrameFile(
        companyId,
        explicitOpeningFrame ?? (playbookOpeningPinned ? playbookOpeningFrame : null),
        playbookOpeningFrame,
        variantId,
      );
      propsWithOpening.openingFrameFile = pickedOpeningFrame;
      // Serialize the flag into the persisted props (design §1.2): the
      // composition's motion-seed lever must be reproducible from props
      // alone, even when the generate server ran without the flag.
      propsWithOpening.diversifyOpening = true;
      const pickedCoverPath = path.join(OPENING_FRAME_DIR, pickedOpeningFrame);
      if (existsSync(pickedCoverPath)) {
        effectiveCoverSource = pickedCoverPath;
      } else if (coverSource) {
        console.warn(
          `[${item.number}] diversify-opening: picked frame ${pickedOpeningFrame} missing under ${OPENING_FRAME_DIR}; keeping caller coverSource`,
        );
      }
    } else if (!explicitOpeningFrame && playbookOpeningFrame) {
      // Flag OFF: the pre-existing playbook fill, byte-identical to the
      // legacy path (props unset -> playbook openingFrameFile).
      propsWithOpening.openingFrameFile = playbookOpeningFrame;
    }
    if (!resumeFreeGates) {
      // Persist the exact props object handed to Remotion. Cache integrity
      // hashes this object; keeping a server-written pre-mutation copy here
      // would make a valid render unverifiable on the next batch run.
      await writeFile(propsPath, JSON.stringify(props, null, 2), "utf8");
      await writeFile(
        mutedPropsPath,
        JSON.stringify(rewriteGeneratedAssetUrls(props, baseUrl)),
      );

      console.log(`[${item.number}] render ${variantId} (Remotion CLI, muted)`);
      await phase("Rendering", 60);
      await renderMutedWithRetry(mutedPropsPath, mutedVideoPath, concurrency);

      console.log(`[${item.number}] audio mix + mux ${variantId}`);
      await phase("Audio mix", 75);
      await buildAudioWav(props, generatedPaths.GENERATED_DIR, wavPath);
      await muxFinalVideo(mutedVideoPath, wavPath, finalPath);
    } else if (input.gate && !speedMode && input.gateNeutralBackground) {
      // A2.3: the neutral-bg QA variant muxes the narration track, and the
      // original WAV died with the crashed attempt. Rebuilding it from the
      // persisted props and narration files is free.
      await phase("Audio mix", 75);
      await buildAudioWav(props, generatedPaths.GENERATED_DIR, wavPath);
    }

    if (effectiveCoverSource) {
      await copyFile(
        effectiveCoverSource,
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
      companyId,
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
    if (!compositionAudit.speedDeterministicReady) {
      throw new Error(
        `rendered composition failed deterministic delivery authority: ${
          [
            ...(compositionAudit.deterministicQa?.issues
              .filter((issue) => issue.severity === "error")
              .map((issue) => issue.message) ?? []),
            ...(compositionAudit.mediaIntegrity?.issues ?? []),
          ].join(" ") || "integrity authority missing"
        }`,
      );
    }
    if (speedMode && compositionAudit.mediaIntegrity?.finalVideo.sha256) {
      try {
        const sample = await enqueueExclusiveTwelveLabsSample({
          companyId,
          variantId,
          scriptNumber: item.number,
          familyKey: twelveLabsSampleFamilyKey(props, selection),
          batchKey,
          videoPath: finalPath,
          videoSha256: compositionAudit.mediaIntegrity.finalVideo.sha256,
          compositionSidecarPath: `${finalPath}.composition.json`,
        });
        if (sample.enqueued) {
          console.log(`[${item.number}] queued non-blocking Twelve Labs ${sample.reason} sample`);
        }
      } catch (error) {
        console.warn(
          `[${item.number}] non-blocking Twelve Labs sample enqueue failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    let gateDecision: string | undefined;
    let gateReport: TwelveLabsGateReport | undefined;
    if (speedMode) {
      gateDecision = "skipped-operator-speed-mode";
    }
    if (input.gate && !speedMode) {
      await phase("QA gate", 80);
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
      if (input.gateNeutralBackground) {
        try {
          await writeFile(
            qaPropsPath,
            JSON.stringify({ ...rewriteGeneratedAssetUrls(props, baseUrl), qaNeutralBackground: true }),
          );
          await renderMutedWithRetry(qaPropsPath, qaMutedPath, concurrency, ["--scale=0.5"]);
          await muxFinalVideo(qaMutedPath, wavPath, qaVideoPath);
          gateVideoPath = qaVideoPath;
        } catch (error) {
          console.warn(`[${item.number}] neutral-bg QA render failed, gating the delivered file: ${error instanceof Error ? error.message.slice(0, 160) : error}`);
        }
      }
      try {
        const { runTwelveLabsFinalGate, evaluateTwelveLabsGate } = await import("@/lib/twelveLabsFinalGate");
        const report = await runTwelveLabsFinalGate({
          companyId: companyId as never,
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
    if (input.gate && !speedMode) {
      const persistedGateReport = await readGateSidecar(finalPath);
      if (!persistedGateReport || persistedGateReport.status !== "completed") {
        throw new Error("Twelve Labs final QA report was not persisted beside the render.");
      }
      gateReport = persistedGateReport;
    }
    const sourceGate = artifactStore.evaluatePublishGate(gateReport);
    artifactStore.upsertRenderArtifact({
      id: `exclusive:${companyId}:${variantId}`,
      variantId,
      companyId,
      pipeline: "exclusive",
      role: "render",
      batchId: batchKey,
      groupId: `exclusive:${companyId}`,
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
        workbook: input.workbookPath,
        scriptNumber: item.number,
        angle: item.angle,
        contractDigest: currentContractDigest,
      },
    });
    if (
      input.autoRepairGate &&
      (companyId === "dapital" || companyId === "cluely") &&
      input.gate &&
      // Speed mode has no gate scores: every render reads unscored, which
      // would push EVERY item into a scoreless repair loop. Repair only
      // makes sense when the Twelve Labs gate actually ran.
      !speedMode &&
      !sourceGate.readyToPost
    ) {
      console.log(`[${item.number}] auto repair gate ${variantId}: decision=${gateReport?.decision ?? "missing"} score=${gateReport?.publishScore ?? "n/a"}`);
      await phase("Repair", 90);
      const repair = await runDapitalAutoRepair({
        company: companyId,
        variantId,
        baseUrl,
        concurrency,
        repairRounds: input.repairRounds,
      });
      repairCandidate = repair.candidate;
      repairScore = repair.score;
      repairChain = repair.chainPath;
      if (repairCandidate) {
        publishVariantId = repairCandidate;
        publishScopedId = getCompanyScopedVariantId(companyId, publishVariantId);
        publishPath = generatedPaths.getGeneratedRenderPath(companyId, publishVariantId);
        gateDecision = repair.decision ?? gateDecision;
        const repairedPropsPath = generatedPaths.getGeneratedPropsPath(companyId, publishVariantId);
        const repairedProps = JSON.parse(await readFile(repairedPropsPath, "utf8")) as CliRenderProps;
        if (contractAuthority) {
          await requireExclusiveCachedAuthorityArtifacts({
            sidecarPath: generatedPaths.getGeneratedQualityContractPath(companyId, publishVariantId),
            propsPath: repairedPropsPath,
            companyId,
            script: item.script,
            expectedDigest: contractAuthority.digest,
          });
          const repairAuthority = requireExclusiveContractAuthority(
            repairedProps.authoritativeQualityContract,
            companyId,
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
          companyId,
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
      id: `exclusive:${companyId}:${publishVariantId}`,
      variantId: publishVariantId,
      companyId,
      pipeline: "exclusive",
      role: publishVariantId === variantId ? "render" : "repair",
      parentArtifactId: publishVariantId === variantId ? undefined : `exclusive:${companyId}:${variantId}`,
      batchId: batchKey,
      groupId: `exclusive:${companyId}`,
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
        workbook: input.workbookPath,
        scriptNumber: item.number,
        angle: item.angle,
        contractDigest: currentContractDigest,
      },
    });
    // Repair-band renders are kept as reviewable deliverables (publishReady
    // false, repair tag in the report) — matching the calibration that
    // shipped the good-66 batch: single-run gate scores swing ±30 on the
    // same video and "repair" is the stable middle, so a hard score floor
    // quarantines mostly-good paid renders. Only confirmed fail and
    // unscored output stay hard-quarantined (a completed mux without a
    // trusted score is still not a product).
    if (!speedMode && publishGate.status !== "pass" && publishGate.status !== "repair") {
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
    const publishPropsPath = generatedPaths.getGeneratedPropsPath(companyId, publishVariantId);
    const publishProps = JSON.parse(await readFile(publishPropsPath, "utf8")) as CliRenderProps;
    if (!await isTrustedCachedCompositionAuditWithMedia({
      audit: publishComposition,
      selection,
      // The calibrated "repair" band is a reviewable delivery candidate
      // even though the artifact store intentionally keeps readyToPost
      // false. This mirrors the pre-integrity trust call's explicit true.
      readyToPost: !speedMode,
      speedMode,
      variantId: publishVariantId,
      finalPath: publishPath,
      props: publishProps,
    })) {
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
      artifactStore.markArtifactSuperseded(`exclusive:${companyId}:${variantId}`, `exclusive:${companyId}:${publishVariantId}`);
    }
    await unlink(wavPath).catch(() => {});
    await deliverOutputs(input.deliverDir, publishPath, publishScopedId);
    console.log(`[${item.number}] done ${publishPath} (${statSync(publishPath).size} bytes)`);
    await phase(speedMode ? "Delivered unscored" : "Ready to post", 100);
    return {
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
    };
  } catch (error) {
    if (isExclusiveJobAbortedError(error)) {
      // Queue-initiated stop/pause (A4): the queue already owns the job's
      // terminal state, and the paid artifacts must stay in place for the
      // A2.3 resume entry — this is not the failure path, so no quarantine.
      throw error;
    }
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
    return {
      number: item.number,
      variantId,
      status: "failed",
      contractDigest: currentContractDigest,
      error: message.slice(0, 400),
    };
  }
}
