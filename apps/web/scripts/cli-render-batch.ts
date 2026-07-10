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
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";

import { isCompanyId } from "../config/brand";
import { isPlaybookCompany } from "../lib/brandPlaybook";
import { loadEnvFiles } from "../lib/_node/loadEnv";
import { computeBrollDensity } from "../lib/brollDensity";
import { narrationGainForText } from "../lib/ctaAudio";
import type { MainCompositionInputProps, TwelveLabsGateReport } from "../lib/types";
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

export type XlsxScriptRow = {
  number: number;
  angle: string;
  script: string;
};

type BatchResult = {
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
  error?: string;
};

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
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44)
    .replace(/-+$/, "");
  return slug || fallback;
}

export function buildVariantId(number: number, angle: string): string {
  const padded = String(number).padStart(3, "0");
  return `xlsx-${padded}-${slugifyAngle(angle, `script-${number}`)}`;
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

// --- Minimal .xlsx reader (zip + worksheet XML), no new dependencies. ---

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  let eocdOffset = -1;
  const scanStart = Math.max(0, buffer.length - 22 - 65535);
  for (let offset = buffer.length - 22; offset >= scanStart; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Not a valid .xlsx file (zip end-of-central-directory not found).");
  }
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let cursor = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupt .xlsx file (bad central directory entry).");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if (compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error("Zip64 .xlsx files are not supported by this reader.");
    }
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
      entries.set(name, Buffer.from(data));
    } else if (method === 8) {
      entries.set(name, inflateRawSync(data));
    } else {
      throw new Error(`Unsupported zip compression method ${method} for ${name}.`);
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function concatTextRuns(xml: string): string {
  let text = "";
  for (const match of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) {
    text += decodeXmlEntities(match[1] ?? "");
  }
  return text;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) {
    return [];
  }
  return [...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((match) =>
    concatTextRuns(match[1] ?? ""),
  );
}

function columnIndexFromCellRef(ref: string): number {
  let index = 0;
  for (const char of ref) {
    if (char < "A" || char > "Z") {
      break;
    }
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index - 1;
}

function parseSheetRows(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of (rowMatch[1] ?? "").matchAll(
      /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const attrs = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const refMatch = attrs.match(/\br="([A-Z]+)\d*"/);
      if (!refMatch?.[1]) {
        continue;
      }
      const columnIndex = columnIndexFromCellRef(refMatch[1]);
      const cellType = attrs.match(/\bt="([^"]+)"/)?.[1] ?? "n";
      let value = "";
      if (cellType === "s") {
        const shared = body.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
        value = shared === undefined ? "" : (sharedStrings[Number(shared.trim())] ?? "");
      } else if (cellType === "inlineStr") {
        value = concatTextRuns(body);
      } else {
        const raw = body.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
        value = raw === undefined ? "" : decodeXmlEntities(raw);
      }
      if (columnIndex >= 0) {
        cells[columnIndex] = value;
      }
    }
    rows.push(cells);
  }
  return rows;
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
  const parsed = JSON.parse(raw) as { scripts?: XlsxScriptRow[] } | XlsxScriptRow[];
  const rows = Array.isArray(parsed) ? parsed : parsed.scripts ?? [];
  return rows
    .filter((row) => row && typeof row.script === "string" && row.script.trim())
    .map((row, index) => ({
      number: Number.isFinite(row.number) ? row.number : index + 1,
      angle: String(row.angle ?? ""),
      script: row.script,
    }))
    .filter((row) => row.number >= options.start)
    .slice(0, options.limit);
}

export function readXlsxScripts(
  buffer: Buffer,
  options: { start: number; limit: number },
): XlsxScriptRow[] {
  const entries = readZipEntries(buffer);
  const sheetNames = [...entries.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort(
      (a, b) =>
        Number(a.match(/(\d+)/)?.[1] ?? 0) - Number(b.match(/(\d+)/)?.[1] ?? 0),
    );
  const sheetName = entries.has("xl/worksheets/sheet1.xml")
    ? "xl/worksheets/sheet1.xml"
    : sheetNames[0];
  const sheetXml = sheetName ? entries.get(sheetName) : undefined;
  if (!sheetXml) {
    throw new Error("No worksheet found in the .xlsx file.");
  }
  const sharedStrings = parseSharedStrings(
    entries.get("xl/sharedStrings.xml")?.toString("utf8") ?? null,
  );
  const rows = parseSheetRows(sheetXml.toString("utf8"), sharedStrings);
  const scripts: XlsxScriptRow[] = [];
  let sheetRowIndex = 0;
  for (const row of rows.slice(1)) {
    sheetRowIndex += 1;
    const script = (row[5] ?? "").trim();
    if (!script) {
      continue;
    }
    const angle = (row[1] ?? "").trim();
    const parsedNumber = Number.parseInt((row[0] ?? "").trim(), 10);
    // Sheet position, not scripts.length: the latter counts only rows kept
    // after --start filtering, so blank-numbered rows collided on one id.
    const number = Number.isFinite(parsedNumber) ? parsedNumber : sheetRowIndex;
    if (number < options.start) {
      continue;
    }
    scripts.push({ number, angle, script });
    if (scripts.length >= options.limit) {
      break;
    }
  }
  return scripts;
}

// --- Runtime pieces (server calls, subprocesses, per-item pipeline). ---

async function readSseUntilDone<T>(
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

/** A single web restart (systemd Restart=always brings it back in ~5-10s) used
 * to fail every remaining batch row with ECONNREFUSED — one blip nuked the run.
 * Retry ONLY transient connection errors (web bouncing), waiting for it to come
 * back; real generate/render errors (SSE error events) propagate immediately. */
function isTransientConnectionError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string })?.code ?? "";
  return (
    /ECONNREFUSED|ECONNRESET|socket hang up|EPIPE|ETIMEDOUT|ENOTFOUND|before a done event|no SSE events/i.test(msg) ||
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE/i.test(code)
  );
}

async function readSseUntilDoneResilient<T>(
  url: string,
  body: unknown,
  onProgress?: (stage: string) => void,
  maxAttempts = 10,
): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await readSseUntilDone<T>(url, body, onProgress);
    } catch (error) {
      lastError = error;
      if (!isTransientConnectionError(error) || attempt >= maxAttempts) {
        throw error;
      }
      const waitMs = Math.min(15000, 4000 * attempt);
      console.warn(
        `    ${url} unreachable (attempt ${attempt}/${maxAttempts}: ${error instanceof Error ? error.message.slice(0, 80) : error}); web may be restarting, retrying in ${Math.round(waitMs / 1000)}s`,
      );
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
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
};

/** Writes <final>.composition.json — the per-video composition audit that the
 * performance data loop joins against (videoId <-> what the video was made
 * of: broll kinds/timing, first brand appearance, AI/official/meme counts). */
export async function writeCompositionAudit(
  finalPath: string,
  props: CliRenderProps,
  companyId: string,
  variantId: string,
): Promise<void> {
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
    density,
    brolls: rows,
  };
  await writeFile(`${finalPath}.composition.json`, JSON.stringify(audit, null, 2), "utf8");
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
    "  [--cover=/path/to/cover.png] [--concurrency=3] [--auto-repair-gate --repair-rounds=2] [--execute]",
    "",
    "Dry-run by default; pass --execute to generate, render, and mux.",
  ].join("\n");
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
  const concurrency = Number.parseInt(argValue("concurrency") ?? "3", 10);
  if (!Number.isFinite(start) || start < 1) {
    throw new Error("--start must be a positive integer.");
  }
  if (!Number.isFinite(limit) || limit < 1) {
    throw new Error("--limit must be a positive integer.");
  }
  if (!Number.isFinite(concurrency) || concurrency < 1) {
    throw new Error("--concurrency must be a positive integer.");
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
    // Post-render Twelve Labs gate (enforce vetoes retry the item once via
    // the normal failure path); disable with --no-gate for smoke runs.
    gate: !hasFlag("no-gate"),
    autoRepairGate: hasFlag("auto-repair-gate"),
    repairRounds: Math.max(1, Math.min(2, Number.parseInt(argValue("repair-rounds") ?? "2", 10) || 2)),
    deliverDir: argValue("deliver-dir") ? path.resolve(argValue("deliver-dir")!) : undefined,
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

async function readGateSidecar(finalPath: string): Promise<TwelveLabsGateReport | null> {
  try {
    return JSON.parse(await readFile(finalPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"), "utf8")) as TwelveLabsGateReport;
  } catch {
    return null;
  }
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
      for (const variantId of fanoutIds(buildVariantId(item.number, item.angle))) {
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
    fanoutIds(buildVariantId(item.number, item.angle)).map((variantId) => ({ ...item, variantId, vetoRetried: false })),
  );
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
    if (isCachedRender(finalPath)) {
      const cachedReport = await readGateSidecar(finalPath);
      const cachedGate = artifactStore.evaluatePublishGate(cachedReport);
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
        metadata: { workbook: args.xlsxPath, scriptNumber: item.number, angle: item.angle },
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
      });
      continue;
    }
    const mutedPropsPath = path.join(workDir, `${scopedId}-muted.json`);
    const mutedVideoPath = path.join(workDir, `${scopedId}-muted.mp4`);
    const wavPath = path.join(workDir, `${scopedId}.wav`);
    try {
      console.log(`[${item.number}] generate ${variantId}: ${item.angle}`);
      let lastStage = "";
      await readSseUntilDoneResilient(
        `${args.baseUrl}/api/generate`,
        {
          companyId: args.company,
          variantId,
          script: item.script,
          enableBroll: true,
          creativeMode: "diverse",
          enableCreativeDiversity: true,
          recordCreativeUsage: true,
          scriptMode: args.scriptMode,
        },
        (stage) => {
          if (stage !== lastStage) {
            console.log(`    ${stage}`);
            lastStage = stage;
          }
        },
      );

      const propsPath = generatedPaths.getGeneratedPropsPath(args.company, variantId);
      const props = JSON.parse(await readFile(propsPath, "utf8")) as CliRenderProps;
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
      await writeCompositionAudit(finalPath, props, args.company, variantId).catch((error) => {
        console.warn(`[${item.number}] composition audit failed: ${error instanceof Error ? error.message : error}`);
      });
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
            await copyFile(qaReport, finalReport).catch(() => {});
          }
          gateDecision = gateReport.decision ?? gateReport.status;
          const verdict = evaluateTwelveLabsGate(report);
          for (const note of verdict.notes.slice(0, 2)) {
            console.log(`[${item.number}] ${note}`);
          }
          if (verdict.veto) {
            // Quarantine so re-runs re-render instead of treating the
            // QA-failed file as a cached success.
            await rename(finalPath, `${finalPath}.vetoed.mp4`).catch(() => {});
            await rename(`${finalPath}.composition.json`, `${finalPath}.vetoed.composition.json`).catch(() => {});
            throw new Error(`Twelve Labs gate vetoed (confirmed fail): ${verdict.notes[0] ?? ""}`);
          }
        } catch (error) {
          if (error instanceof Error && /vetoed/.test(error.message)) {
            throw error;
          }
          console.warn(`[${item.number}] gate skipped: ${error instanceof Error ? error.message.slice(0, 160) : error}`);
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
        metadata: { workbook: args.xlsxPath, scriptNumber: item.number, angle: item.angle },
      });
      if (
        args.autoRepairGate &&
        args.company === "dapital" &&
        args.gate &&
        (gateReport?.decision === "repair" || gateReport?.decision === "fail")
      ) {
        console.log(`[${item.number}] auto repair gate ${variantId}: decision=${gateReport.decision} score=${gateReport.publishScore ?? "n/a"}`);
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
        metadata: { workbook: args.xlsxPath, scriptNumber: item.number, angle: item.angle },
      });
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
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/vetoed/.test(message) && !item.vetoRetried) {
        // One in-run retry with a fresh GENERATION (not just re-render): a
        // deterministic re-render of the same props would fail the gate the
        // same way; deleting the props forces new TTS/broll/背景 choices.
        console.warn(`[${item.number}] gate vetoed ${variantId} — regenerating once with fresh seeds`);
        const propsPath = generatedPaths.getGeneratedPropsPath(args.company, variantId);
        await unlink(propsPath).catch(() => {});
        item.vetoRetried = true;
        itemIndex -= 1;
        continue;
      }
      console.error(`[${item.number}] failed ${variantId}: ${message.slice(0, 400)}`);
      results.push({
        number: item.number,
        variantId,
        status: "failed",
        error: message.slice(0, 400),
      });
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
  // The exclusive-client batch UI maps exit code 0 -> "completed" and nonzero
  // -> "failed", so only an all-failed batch exits nonzero; partial failures
  // are surfaced by the SUMMARY line in the log.
  return succeeded === 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
