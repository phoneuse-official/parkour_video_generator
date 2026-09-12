import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { BACKGROUND_VIDEOS } from "@/config/backgroundVideos";
import { companyIdErrorMessage, type CompanyConfig } from "@/config/brand";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import {
  scoreRenderedVideoNeuralVirality,
  type NeuralViralityReport,
} from "@/lib/_node/neuralVirality";
import { openaiVisionStructuredOutput } from "@/lib/openai";
import { repairFrameCaptionTimelines } from "@/lib/toFrameSegments";
import {
  GENERATED_BACKGROUNDS_DIR,
  GENERATED_BROLL_DIR,
  GENERATED_DIR,
  generatedAssetUrl,
  getGeneratedPropsPath,
  getGeneratedRenderPath,
  resolveGeneratedPath,
  type RenderOutputScope,
} from "@/lib/generatedPaths";
import { writeRenderedPostTextFile } from "@/lib/renderPostText";
import { canReuseExistingRender } from "@/lib/renderReuse";
import { buildDapitalRenderQa } from "@/lib/dapitalRenderQa";
import { narrationGainForText } from "@/lib/ctaAudio";
import { buildPersistedCompositionContractBindingAudit } from "@/lib/exclusiveCompositionBinding";
import {
  preflightRenderMedia,
  type RenderMediaPreflightIssue,
} from "@/lib/renderMediaPreflight";
import { loadBrandPlaybook } from "@/lib/brandPlaybook";
import { openingFrameAssetParts } from "@/lib/openingFrame";
import {
  isSelectedBackgroundVideo,
  type FrameBroll,
  type MainCompositionInputProps,
} from "@/lib/types";
import { recordCreativeUsage } from "@/lib/creativeUsageStore";
import { runTwelveLabsFinalGate } from "@/lib/twelveLabsFinalGate";
import { isSafeVariantId } from "@/lib/variant";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 600;

const ENTRY_POINT = path.join(process.cwd(), "remotion", "index.ts");
const COMPOSITION_ID = "Main";
const CPU_COUNT = os.cpus().length;
const DEFAULT_RENDER_CONCURRENCY = Math.max(1, Math.min(8, CPU_COUNT - 1));
const RENDER_CONCURRENCY = Math.max(
  1,
  Math.min(
    CPU_COUNT,
    Number(process.env.REMOTION_RENDER_CONCURRENCY ?? DEFAULT_RENDER_CONCURRENCY) || DEFAULT_RENDER_CONCURRENCY,
  ),
);
const DRAFT_RENDER_SCALE = 0.85;
const DRAFT_RENDER_CRF = 25;
const FINAL_RENDER_CRF = 20;
const MIN_ACCEPTABLE_RENDER_FPS = 29.5;
const RENDER_LOCK_STALE_MS = 20 * 60 * 1000;
const DISABLED_RENDER_BACKGROUND_IDS = new Set(["background-015"]);
const PREFERRED_RENDER_BACKGROUND_IDS = [
  "background-032",
  "background-033",
  "background-020",
  "background-024",
  "background-030",
  "background-043",
  "background-018",
  "background-019",
  "background-022",
];
const execFileAsync = promisify(execFile);

function localBrollAssetPathFromUrl(url: string): string | null {
  if (url.startsWith("/generated/")) {
    const parts = url
      .slice("/generated/".length)
      .split("/")
      .map((part) => decodeURIComponent(part))
      .filter(Boolean);
    return resolveGeneratedPath(parts);
  }

  const normalized = url.startsWith("/assets/")
    ? url.slice("/assets/".length)
    : url.startsWith("assets/")
      ? url.slice("assets/".length)
      : null;
  if (!normalized) {
    return null;
  }
  const parts = normalized
    .split("/")
    .map((part) => decodeURIComponent(part))
    .filter(Boolean);
  if (
    parts.length === 0 ||
    parts.some((part) => part === "." || part === ".." || path.isAbsolute(part))
  ) {
    return null;
  }
  const root = path.resolve(process.cwd(), "public", "assets");
  const filePath = path.resolve(root, ...parts);
  return filePath.startsWith(`${root}${path.sep}`) ? filePath : null;
}

async function transcodeGifBrollToMp4(broll: FrameBroll): Promise<FrameBroll> {
  if (broll.mediaType !== "gif") {
    return broll;
  }
  const source = localBrollAssetPathFromUrl(broll.url);
  if (!source) {
    return broll;
  }
  const fingerprint = createHash("sha1")
    .update(`${broll.url}:${source}`)
    .digest("hex")
    .slice(0, 16);
  const filename = `gif-broll-${fingerprint}.mp4`;
  const output = path.join(GENERATED_BROLL_DIR, filename);

  try {
    const existing = await stat(output).catch(() => null);
    if (!existing || existing.size <= 0) {
      await mkdir(GENERATED_BROLL_DIR, { recursive: true });
      const tmp = path.join(GENERATED_BROLL_DIR, `.tmp-${filename}`);
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        source,
        "-movflags",
        "+faststart",
        "-pix_fmt",
        "yuv420p",
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        tmp,
      ], { timeout: 30_000 });
      await stat(tmp);
      await copyFileWithStreamFallback(tmp, output);
    }
    return {
      ...broll,
      url: generatedAssetUrl("broll", filename),
      mediaType: "video",
      title: broll.title ? `${broll.title} (render-safe mp4)` : "Render-safe GIF B-roll",
    };
  } catch (error) {
    console.warn(
      `[render] Failed to transcode GIF B-roll for line asset ${broll.url}; it will be skipped if preflight rejects it:`,
      error,
    );
    return broll;
  }
}

async function normalizeGifBrollForRender(
  inputProps: MainCompositionInputProps,
): Promise<MainCompositionInputProps> {
  const segments = await Promise.all(inputProps.segments.map(async (segment) => {
    const broll = segment.broll
      ? await transcodeGifBrollToMp4(segment.broll)
      : segment.broll;
    const brolls = segment.brolls
      ? await Promise.all(segment.brolls.map((item) => transcodeGifBrollToMp4(item)))
      : segment.brolls;
    return { ...segment, broll, brolls };
  }));

  return { ...inputProps, segments };
}

async function noAudioGeneratedVideoUrl(url: string): Promise<string> {
  const source = generatedAssetPathFromUrl(url);
  if (!source || !/\.(?:mp4|mov)$/i.test(source)) {
    return url;
  }
  try {
    const sourceStats = await stat(source);
    const ext = path.extname(source).toLowerCase() || ".mp4";
    const hash = createHash("sha1")
      .update(source)
      .update(String(sourceStats.mtimeMs))
      .update(String(sourceStats.size))
      .digest("hex")
      .slice(0, 14);
    const outputName = `render-safe-nosound-${hash}${ext}`;
    const output = path.join(GENERATED_BROLL_DIR, outputName);
    const existing = await stat(output).catch(() => null);
    if (!existing || existing.size <= 0) {
      await mkdir(GENERATED_BROLL_DIR, { recursive: true });
      const tmp = path.join(GENERATED_BROLL_DIR, `.tmp-${outputName}`);
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        source,
        "-map",
        "0:v:0",
        "-an",
        "-c:v",
        "copy",
        "-movflags",
        "+faststart",
        tmp,
      ], { timeout: 60_000 });
      await stat(tmp);
      await copyFileWithStreamFallback(tmp, output);
    }
    return generatedAssetUrl("broll", outputName);
  } catch (error) {
    console.warn(
      `[render] Failed to strip audio from visual video asset ${url}; keeping original URL:`,
      error,
    );
    return url;
  }
}

async function prepareNoAudioVideoAssetsForRender(
  inputProps: MainCompositionInputProps,
): Promise<MainCompositionInputProps> {
  const segments = await Promise.all(inputProps.segments.map(async (segment) => {
    const mapBroll = async (broll: FrameBroll): Promise<FrameBroll> => {
      if (broll.mediaType !== "video") {
        return broll;
      }
      return {
        ...broll,
        url: await noAudioGeneratedVideoUrl(broll.url),
      };
    };
    return {
      ...segment,
      broll: segment.broll ? await mapBroll(segment.broll) : segment.broll,
      brolls: segment.brolls ? await Promise.all(segment.brolls.map((item) => mapBroll(item))) : segment.brolls,
    };
  }));

  const background = inputProps.background
    ? {
        ...inputProps.background,
        path: await noAudioGeneratedVideoUrl(inputProps.background.path),
        clips: inputProps.background.clips
          ? await Promise.all(inputProps.background.clips.map(async (clip) => ({
              ...clip,
              path: await noAudioGeneratedVideoUrl(clip.path),
            })))
          : inputProps.background.clips,
      }
    : inputProps.background;

  return { ...inputProps, background, segments };
}

function dropFailedBrollRefs(
  inputProps: MainCompositionInputProps,
  issues: RenderMediaPreflightIssue[],
): MainCompositionInputProps {
  const brollIssues = issues.filter((issue) => issue.kind === "broll");
  if (brollIssues.length === 0) {
    return inputProps;
  }

  const shouldDrop = (lineNumber: number, broll: { url: string; title?: string }) =>
    brollIssues.some((issue) =>
      issue.lineNumber === lineNumber &&
      (issue.url === broll.url || (issue.title && issue.title === broll.title))
    );

  return {
    ...inputProps,
    segments: inputProps.segments.map((segment) => {
      const broll = segment.broll && shouldDrop(segment.lineNumber, segment.broll)
        ? null
        : segment.broll;
      const brolls = segment.brolls?.filter((item) => !shouldDrop(segment.lineNumber, item));
      return {
        ...segment,
        broll,
        ...(segment.brolls ? { brolls } : {}),
      };
    }),
  };
}

type RenderFrameQa = {
  qaScore: number;
  bestCoverFrameId?: string;
  bestCoverTimestampSec?: number;
  issues: string[];
  notes: string;
  sampledFrames: Array<{
    frameId: string;
    timestampSec: number;
    url?: string;
  }>;
};

type G = typeof globalThis & {
  __remotionBundleUrl?: string;
  __remotionBundleKey?: string;
  __remotionIsRendering?: boolean;
  __remotionRenderStartedAt?: number;
};

const g = globalThis as G;

function applyDapitalRenderGate(
  frameQa: { qa: RenderFrameQa; posterUrl?: string },
  inputProps: MainCompositionInputProps,
): { qa: RenderFrameQa; posterUrl?: string } {
  const report = buildDapitalRenderQa(inputProps);
  if (!report.applicable) {
    return frameQa;
  }
  const gateIssues = report.issues.map(
    (issue) => `[render-gate:${issue.severity}] line ${issue.lineNumber}: ${issue.message}`,
  );
  const existingScore = frameQa.qa.sampledFrames.length > 0 ? frameQa.qa.qaScore : 100;
  const notes = frameQa.qa.notes
    ? `${frameQa.qa.notes} ${report.notes}`
    : report.notes;
  return {
    ...frameQa,
    qa: {
      ...frameQa.qa,
      qaScore: Math.min(existingScore, report.score),
      issues: [...frameQa.qa.issues, ...gateIssues].slice(0, 10),
      notes,
    },
  };
}

type RenderRequestBody = {
  companyId?: unknown;
  variantId?: unknown;
  quality?: "draft" | "final";
  analysisMode?: "fast" | "full";
  renderConcurrency?: unknown;
  disableAudio?: unknown;
  disableSfx?: unknown;
  forceManualAudioMux?: unknown;
  reuseExistingRender?: unknown;
  smoke?: unknown;
  scope?: unknown;
  outputScope?: unknown;
  title?: unknown;
  keyword?: unknown;
  script?: unknown;
  caption?: unknown;
  dmTemplate?: unknown;
  sourceUrl?: unknown;
};

function isBundlerServiceFailure(message: string): boolean {
  return (
    /esbuild/i.test(message) ||
    /module build failed/i.test(message) ||
    /service (was stopped|is no longer running)/i.test(message) ||
    // macOS periodically purges /var/folders temp dirs under a long-running
    // dev server; a half-deleted bundle must trigger a rebundle, not a wedge.
    /remotion-webpack-bundle/i.test(message)
  );
}

async function remotionBundleExists(bundleUrl: string | undefined): Promise<boolean> {
  if (!bundleUrl) {
    return false;
  }
  try {
    // Check both entry files: temp cleanup can remove bundle.js while
    // index.html survives, which previously passed this guard and wedged
    // every subsequent render on the stale bundle.
    const [indexInfo, bundleInfo] = await Promise.all([
      stat(path.join(bundleUrl, "index.html")),
      stat(path.join(bundleUrl, "bundle.js")),
    ]);
    return indexInfo.isFile() && indexInfo.size > 0 && bundleInfo.isFile() && bundleInfo.size > 0;
  } catch {
    return false;
  }
}

function parseRenderScope(
  body: Pick<RenderRequestBody, "smoke" | "scope" | "outputScope">,
): RenderOutputScope {
  return body.smoke === true ||
    body.scope === "smoke" ||
    body.outputScope === "smoke"
    ? "smoke"
    : "production";
}

function encodeSse(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

function parseFrameRate(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const [numeratorRaw, denominatorRaw] = trimmed.split("/");
  if (denominatorRaw !== undefined) {
    const numerator = Number(numeratorRaw);
    const denominator = Number(denominatorRaw);
    if (Number.isFinite(numerator) && Number.isFinite(denominator) && denominator > 0) {
      return numerator / denominator;
    }
    return null;
  }
  const direct = Number(trimmed);
  return Number.isFinite(direct) && direct > 0 ? direct : null;
}

async function probeVideoFps(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=avg_frame_rate",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    return parseFrameRate(stdout);
  } catch {
    return null;
  }
}

async function probeVideoDuration(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const parsed = Number(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function renderPublicUrl(filePath: string): string | undefined {
  const relative = path.relative(GENERATED_DIR, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return undefined;
  }
  return `/generated/${relative.split(path.sep).map((part) => encodeURIComponent(part)).join("/")}`;
}

/**
 * Fires the Twelve Labs semantic gate after a production render without
 * blocking the SSE response; the report lands in the render's sidecar JSON
 * and is served by /api/quality/twelvelabs. The gate itself never throws.
 */
function scheduleTwelveLabsGate(params: {
  companyId: MainCompositionInputProps["companyId"];
  variantId: string;
  renderScope: "production" | "smoke";
  videoPath: string;
  inputProps: MainCompositionInputProps;
}): void {
  if (params.renderScope !== "production") {
    return;
  }
  void runTwelveLabsFinalGate({
    companyId: params.companyId,
    variantId: params.variantId,
    scope: "production",
    videoPath: params.videoPath,
    inputProps: params.inputProps,
  }).catch((error) => {
    console.warn(
      "[render] Twelve Labs final gate failed:",
      error instanceof Error ? error.message : String(error),
    );
  });
}

async function extractStillFrame(params: {
  inputPath: string;
  outputPath: string;
  timestampSec: number;
}): Promise<void> {
  await mkdir(path.dirname(params.outputPath), { recursive: true });
  await execFileAsync("ffmpeg", [
    "-y",
    "-ss",
    String(Math.max(0, params.timestampSec)),
    "-i",
    params.inputPath,
    "-frames:v",
    "1",
    "-q:v",
    "2",
    params.outputPath,
  ]);
}

function sampleRenderTimestamps(durationSec: number): number[] {
  const safeDuration = Math.max(0.5, durationSec);
  return Array.from(new Set([
    0.4,
    1.2,
    2.5,
    Math.min(5, safeDuration * 0.08),
    safeDuration * 0.25,
    safeDuration * 0.5,
    safeDuration * 0.75,
    Math.max(0.4, safeDuration - 1),
  ].map((value) => Math.round(Math.min(Math.max(0.2, value), Math.max(0.2, safeDuration - 0.2)) * 10) / 10)));
}

async function frameDataUrl(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return `data:image/jpeg;base64,${bytes.toString("base64")}`;
}

async function analyzeRenderedFrames(params: {
  outputPath: string;
  companyId: string;
  variantId: string;
  durationSec: number | null;
}): Promise<{ qa: RenderFrameQa; posterUrl?: string }> {
  const durationSec = params.durationSec ?? 90;
  const scopedName = path.basename(params.outputPath, ".mp4");
  const renderDir = path.dirname(params.outputPath);
  const frameDir = path.join(renderDir, `${scopedName}-frames`);
  const timestamps = sampleRenderTimestamps(durationSec);
  const frames: RenderFrameQa["sampledFrames"] = [];

  for (let index = 0; index < timestamps.length; index++) {
    const timestampSec = timestamps[index];
    const frameId = `frame-${String(index + 1).padStart(2, "0")}`;
    const frameFile = `${frameId}-${Math.round(timestampSec * 1000)}.jpg`;
    const outputPath = path.join(frameDir, frameFile);
    try {
      await extractStillFrame({ inputPath: params.outputPath, outputPath, timestampSec });
      frames.push({
        frameId,
        timestampSec,
        url: renderPublicUrl(outputPath),
      });
    } catch (error) {
      console.warn(
        `[render] frame extraction skipped at ${timestampSec}s: ${
          error instanceof Error ? error.message.split("\n")[0] : String(error)
        }`,
      );
    }
  }

  if (frames.length === 0) {
    return {
      qa: {
        qaScore: 50,
        issues: ["Could not extract render QA frames."],
        notes: "Render completed, but frame QA could not sample stills.",
        sampledFrames: [],
      },
    };
  }

  const posterPath = path.join(renderDir, `${scopedName}-poster.jpg`);
  const openingFrame = frames.find((frame) => frame.timestampSec <= 2.5) ?? frames[0];
  const openingFramePath = path.join(frameDir, `${openingFrame.frameId}-${Math.round(openingFrame.timestampSec * 1000)}.jpg`);

  if (!process.env.OPENAI_API_KEY) {
    await copyFile(openingFramePath, posterPath);
    return {
      posterUrl: renderPublicUrl(posterPath),
      qa: {
        qaScore: 70,
        bestCoverFrameId: openingFrame.frameId,
        bestCoverTimestampSec: openingFrame.timestampSec,
        issues: [],
        notes: "Frame QA used heuristic cover selection because OPENAI_API_KEY is unavailable.",
        sampledFrames: frames,
      },
    };
  }

  try {
    const result = await openaiVisionStructuredOutput<{
      qaScore: number;
      bestCoverFrameId: string;
      issues: string[];
      notes: string;
    }>({
      frames: await Promise.all(
        frames.map(async (frame) => ({
          frameId: frame.frameId,
          timestampSec: frame.timestampSec,
          dataUrl: await frameDataUrl(path.join(frameDir, `${frame.frameId}-${Math.round(frame.timestampSec * 1000)}.jpg`)),
        })),
      ),
      prompt: [
        "Review these sampled frames from a vertical short-form video render.",
        "Choose the best cover frame and flag visible quality problems.",
        "qaScore must be an integer from 0 to 100, where 90 is excellent, 70 is publishable, and 50 is weak.",
        "Score harshly for blank frames, unreadable captions, captions covering faces or B-roll, tiny/irrelevant B-roll, broken media, or visually boring first frames.",
        "Do not penalize visible Minecraft parkour background just because a half of the frame is background; the background is part of the format unless it is blank, frozen, or visually dead.",
        "Prefer a cover frame from the first 3 seconds if it is visually strong. It should make someone stop scrolling.",
        "Return concise issues only when actionable.",
      ].join("\n"),
      schemaName: "render_frame_qa",
      maxOutputTokens: 900,
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          qaScore: { type: "number" },
          bestCoverFrameId: { type: "string" },
          issues: { type: "array", items: { type: "string" }, maxItems: 6 },
          notes: { type: "string" },
        },
        required: ["qaScore", "bestCoverFrameId", "issues", "notes"],
      },
    });
    const winner = frames.find((frame) => frame.frameId === result.bestCoverFrameId) ?? openingFrame;
    const rawQaScore = Number.isFinite(result.qaScore) ? result.qaScore : 0;
    const normalizedQaScore = rawQaScore > 0 && rawQaScore <= 10 ? rawQaScore * 10 : rawQaScore;
    await copyFile(
      path.join(frameDir, `${winner.frameId}-${Math.round(winner.timestampSec * 1000)}.jpg`),
      posterPath,
    );
    return {
      posterUrl: renderPublicUrl(posterPath),
      qa: {
        qaScore: Math.max(0, Math.min(100, Math.round(normalizedQaScore))),
        bestCoverFrameId: winner.frameId,
        bestCoverTimestampSec: winner.timestampSec,
        issues: result.issues.filter((issue) => typeof issue === "string").slice(0, 6),
        notes: result.notes,
        sampledFrames: frames,
      },
    };
  } catch (error) {
    await copyFile(openingFramePath, posterPath);
    return {
      posterUrl: renderPublicUrl(posterPath),
      qa: {
        qaScore: 70,
        bestCoverFrameId: openingFrame.frameId,
        bestCoverTimestampSec: openingFrame.timestampSec,
        issues: ["Vision QA failed; using heuristic cover frame."],
        notes: error instanceof Error ? error.message : String(error),
        sampledFrames: frames,
      },
    };
  }
}

async function loadInputProps(filePath: string): Promise<MainCompositionInputProps> {
  const raw = await readFile(filePath, "utf8");
  const props = JSON.parse(raw) as MainCompositionInputProps;
  const background = isSelectedBackgroundVideo(props.background)
    ? props.background
    : null;
  if (props.background != null && background === null) {
    console.warn(`Render: discarding malformed background in ${filePath}`);
  }
  return {
    ...props,
    background,
  };
}

function normalizeInputPropsForCompany(
  props: MainCompositionInputProps,
  company: CompanyConfig | null,
): MainCompositionInputProps {
  if (!company) {
    return props;
  }
  return {
    ...props,
    companyId: company.id,
    companyAssetFolder: company.assetFolder,
    // Resolved here because the composition bundle cannot read playbooks.
    openingFrameFile:
      loadBrandPlaybook(company.id)?.openingFrameFile ?? props.openingFrameFile,
  };
}

/** Opening cover frame with the playbook file winning over the legacy map. */
function openingFramePartsForProps(props: MainCompositionInputProps): [string, string] {
  return openingFrameAssetParts(
    props.companyId,
    props.openingFrameFile ?? loadBrandPlaybook(props.companyId)?.openingFrameFile,
  );
}

function stableIndex(seed: string, length: number): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % length;
}

async function repairDisabledRenderBackground(
  props: MainCompositionInputProps,
  variantId: string,
): Promise<MainCompositionInputProps> {
  if (props.background && !DISABLED_RENDER_BACKGROUND_IDS.has(props.background.id)) {
    return props;
  }

  let cachedFiles: string[];
  try {
    cachedFiles = await readdir(GENERATED_BACKGROUNDS_DIR);
  } catch {
    cachedFiles = [];
  }

  const cachedIds = new Set(
    cachedFiles
      .filter((file) => /^background-[\w-]+\.mp4$/.test(file))
      .map((file) => file.replace(/\.mp4$/, "")),
  );
  const options = PREFERRED_RENDER_BACKGROUND_IDS
    .filter((id) => cachedIds.has(id) && !DISABLED_RENDER_BACKGROUND_IDS.has(id))
    .map((id) => BACKGROUND_VIDEOS.find((background) => background.id === id))
    .filter((background): background is NonNullable<typeof background> => Boolean(background));
  if (options.length === 0) {
    const remoteOptions = BACKGROUND_VIDEOS.filter((background) =>
      /^https?:\/\//i.test(background.path) && !DISABLED_RENDER_BACKGROUND_IDS.has(background.id),
    );
    if (remoteOptions.length > 0) {
      const picked = remoteOptions[stableIndex(`${variantId}:remote-background`, remoteOptions.length)];
      const maxStartSec = Math.max(0, picked.durationSec - 120);
      const startSec = maxStartSec > 12
        ? 12 + (stableIndex(`${variantId}:${picked.id}:start`, 10_000) / 10_000) * (maxStartSec - 12)
        : 0;
      return {
        ...props,
        background: {
          id: picked.id,
          path: picked.path,
          startSec,
          durationSec: picked.durationSec,
        },
        visualStyle: props.visualStyle
          ? {
              ...props.visualStyle,
              backgroundId: picked.id,
              backgroundStartBucket: Math.floor(startSec / 10),
              backgroundTags: picked.tags ?? [],
            }
          : props.visualStyle,
      };
    }
    return {
      ...props,
      background: null,
    };
  }

  const requestedBackgroundId = props.background?.id ?? "missing-background";
  const picked = options[stableIndex(`${variantId}:${requestedBackgroundId}`, options.length)];
  const maxStartSec = Math.max(0, picked.durationSec - 120);
  const startSec = maxStartSec > 12
    ? 12 + (stableIndex(`${variantId}:${picked.id}:start`, 10_000) / 10_000) * (maxStartSec - 12)
    : 0;
  return {
    ...props,
    background: {
      id: picked.id,
      path: generatedAssetUrl("backgrounds", `${picked.id}.mp4`),
      startSec,
    },
    visualStyle: props.visualStyle
      ? {
          ...props.visualStyle,
          backgroundId: picked.id,
          backgroundStartBucket: Math.floor(startSec / 10),
          backgroundTags: picked.tags ?? [],
        }
      : props.visualStyle,
  };
}

function normalizeBrollCaptionLayout(
  props: MainCompositionInputProps,
): MainCompositionInputProps {
  let changed = false;
  const segments = props.segments.map((segment) => {
    const hasBroll = Boolean(segment.broll || segment.brolls?.length);
    if (!hasBroll || segment.captionGroups.length === 0) {
      return segment;
    }

    const captionGroups = segment.captionGroups.map((group) => {
      const yPercent = group.layout.yPercent ?? 66;
      const nextY = yPercent < 40 ? yPercent : 48;
      const nextMaxWidth = Math.min(group.layout.maxWidth ?? 1040, 1040);
      const nextFontSize = Math.min(164, Math.max(group.layout.fontSize, Math.round(group.layout.fontSize * 1.1)));
      if (
        nextY === yPercent &&
        nextMaxWidth === group.layout.maxWidth &&
        nextFontSize === group.layout.fontSize
      ) {
        return group;
      }
      changed = true;
      return {
        ...group,
        layout: {
          ...group.layout,
          yPercent: nextY,
          maxWidth: nextMaxWidth,
          fontSize: nextFontSize,
        },
      };
    });

    return {
      ...segment,
      captionGroups,
    };
  });

  return changed
    ? {
        ...props,
        segments,
      }
    : props;
}

async function collectLatestMtimeMs(target: string): Promise<number> {
  const info = await stat(target);
  if (!info.isDirectory()) {
    return info.mtimeMs;
  }

  const entries = await readdir(target, { withFileTypes: true });
  let latest = info.mtimeMs;
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".next") {
      continue;
    }
    const childPath = path.join(target, entry.name);
    latest = Math.max(latest, await collectLatestMtimeMs(childPath));
  }
  return latest;
}

async function getRemotionBundleKey(): Promise<string> {
  const watchedPaths = [
    ENTRY_POINT,
    path.join(process.cwd(), "remotion"),
    path.join(process.cwd(), "config", "brand.ts"),
    path.join(process.cwd(), "config", "characters.ts"),
    path.join(process.cwd(), "lib", "types.ts"),
    path.join(process.cwd(), "lib", "openingFrame.ts"),
  ];
  const mtimes = await Promise.all(watchedPaths.map((target) => collectLatestMtimeMs(target)));
  return mtimes.map((mtime) => Math.round(mtime)).join(":");
}

function generatedUrlToParts(url: string | undefined | null): string[] | null {
  if (!url?.startsWith("/generated/")) {
    return null;
  }
  return url
    .slice("/generated/".length)
    .split("/")
    .map((part) => decodeURIComponent(part))
    .filter(Boolean);
}

function collectReferencedGeneratedAssets(
  props: MainCompositionInputProps,
): string[][] {
  const assets: string[][] = [];
  for (const segment of props.segments) {
    const audioParts = generatedUrlToParts(segment.audioUrl);
    if (audioParts) assets.push(audioParts);
    for (const broll of segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : []) {
      const brollParts = generatedUrlToParts(broll.url);
      if (brollParts) assets.push(brollParts);
    }
  }
  const backgroundParts = generatedUrlToParts(props.background?.path);
  if (backgroundParts) assets.push(backgroundParts);
  for (const clip of props.background?.clips ?? []) {
    const clipParts = generatedUrlToParts(clip.path);
    if (clipParts) assets.push(clipParts);
  }

  const seen = new Set<string>();
  return assets.filter((parts) => {
    const key = parts.join("/");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function absoluteGeneratedUrl(url: string, origin: string): string {
  if (!url.startsWith("/generated/")) {
    return url;
  }
  return new URL(url, origin).toString();
}

function absolutizeGeneratedAssetUrls(
  props: MainCompositionInputProps,
  origin: string,
): MainCompositionInputProps {
  const mapBroll = (broll: MainCompositionInputProps["segments"][number]["broll"]) =>
    broll ? { ...broll, url: absoluteGeneratedUrl(broll.url, origin) } : broll;
  const background = props.background
    ? {
        ...props.background,
        path: absoluteGeneratedUrl(props.background.path, origin),
        clips: props.background.clips?.map((clip) => ({
          ...clip,
          path: absoluteGeneratedUrl(clip.path, origin),
        })),
      }
    : props.background;

  return {
    ...props,
    assetBaseUrl: origin,
    background,
    segments: props.segments.map((segment) => ({
      ...segment,
      audioUrl: absoluteGeneratedUrl(segment.audioUrl, origin),
      broll: mapBroll(segment.broll),
      brolls: segment.brolls?.map((broll) => mapBroll(broll)!),
    })),
    spanningBrolls: props.spanningBrolls?.map((broll) => mapBroll(broll)!),
  };
}

function generatedAssetPathFromUrl(url: string | undefined | null): string | null {
  const parts = generatedUrlToParts(url);
  if (!parts) {
    return null;
  }
  return resolveGeneratedPath(parts);
}

function atempoFilter(rate: number | undefined): string {
  const safeRate = typeof rate === "number" && Number.isFinite(rate) && rate > 0
    ? rate
    : 1;
  if (Math.abs(safeRate - 1) < 0.001) {
    return "";
  }
  const filters: string[] = [];
  let remaining = safeRate;
  while (remaining > 2) {
    filters.push("atempo=2");
    remaining /= 2;
  }
  while (remaining < 0.5) {
    filters.push("atempo=0.5");
    remaining /= 0.5;
  }
  filters.push(`atempo=${remaining.toFixed(4)}`);
  return `,${filters.join(",")}`;
}

function isRemotionAudioTempFailure(message: string): boolean {
  if (!/\bNo such file or directory\b/i.test(message)) {
    return false;
  }
  if (/\bremotion-audio-(?:mixing|preprocessing)\b/i.test(message)) {
    return true;
  }
  return /\bremotion-v[\w.-]+-[^\s]*\/remotion-assets-dir\/[^\s]+\.(?:mp3|wav|m4a|aac|mp4|mov)\b/i.test(message) ||
    /\b-select_streams\s+a:0\b/i.test(message);
}

async function buildManualNarrationAudio(params: {
  inputProps: MainCompositionInputProps;
  outputPath: string;
}): Promise<void> {
  const fps = params.inputProps.fps ?? 30;
  const inputs: string[] = [];
  const filterParts: string[] = [];
  const labels: string[] = [];
  let totalDurationSec = 0;

  for (const [segmentIndex, segment] of params.inputProps.segments.entries()) {
    const audioPath = generatedAssetPathFromUrl(segment.audioUrl);
    const segmentDurationSec = Math.max(0.05, segment.durationInFrames / fps);
    const label = `s${segmentIndex}`;
    labels.push(`[${label}]`);
    if (!audioPath) {
      filterParts.push(
        `anullsrc=r=48000:cl=mono,atrim=0:${segmentDurationSec.toFixed(3)},asetpts=N/SR/TB[${label}]`,
      );
      totalDurationSec += segmentDurationSec;
      continue;
    }
    const inputIndex = inputs.length;
    inputs.push(audioPath);
    const gain = narrationGainForText(segment.text);
    const volumeFilter = Math.abs(gain - 1) > 1e-6 ? `,volume=${gain.toFixed(3)}` : "";
    filterParts.push(
      `[${inputIndex}:a]aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono${atempoFilter(segment.audioPlaybackRate)}${volumeFilter},apad,atrim=0:${segmentDurationSec.toFixed(3)},asetpts=N/SR/TB[${label}]`,
    );
    totalDurationSec += segmentDurationSec;
  }

  totalDurationSec = Math.max(0.1, totalDurationSec);
  await mkdir(path.dirname(params.outputPath), { recursive: true });

  if (labels.length === 0) {
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=48000:cl=stereo",
      "-t",
      totalDurationSec.toFixed(3),
      "-c:a",
      "pcm_s16le",
      "-ar",
      "48000",
      params.outputPath,
    ], { timeout: 120_000 });
    return;
  }

  // The manual mux replaces Remotion's full audio render, so it must carry
  // the music bed and typed SFX events too — narration-only output here
  // silently strips the beat pipeline's audio layers from the final MP4.
  const publicAssetPath = (relPath: string): string | null => {
    const resolved = path.join(process.cwd(), "public", relPath);
    return existsSync(resolved) ? resolved : null;
  };
  const extraInputArgs: string[] = [];
  const mixLabels: string[] = [];
  let extraIndex = inputs.length;

  const musicBed = params.inputProps.musicBed;
  if (musicBed?.enabled && params.inputProps.disableAudio !== true && musicBed.assetPath) {
    const musicPath = publicAssetPath(musicBed.assetPath);
    if (musicPath) {
      const musicVolume = musicBed.ducking?.enabled
        ? musicBed.ducking.voiceActiveVolume
        : musicBed.volume;
      extraInputArgs.push("-stream_loop", "-1", "-i", musicPath);
      filterParts.push(
        `[${extraIndex}:a]aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono,volume=${musicVolume.toFixed(3)},atrim=0:${totalDurationSec.toFixed(3)}[mus]`,
      );
      mixLabels.push("[mus]");
      extraIndex += 1;
    }
  }
  if (params.inputProps.disableSfx !== true) {
    for (const [eventIndex, event] of (params.inputProps.sfxEvents ?? []).entries()) {
      if (!event.assetPath) continue;
      const sfxPath = publicAssetPath(event.assetPath);
      if (!sfxPath) continue;
      const delayMs = Math.max(0, Math.round((event.frame / fps) * 1000));
      extraInputArgs.push("-i", sfxPath);
      filterParts.push(
        `[${extraIndex}:a]aresample=48000,aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=mono,volume=${(event.volume ?? 0.3).toFixed(3)},adelay=${delayMs}[sfx${eventIndex}]`,
      );
      mixLabels.push(`[sfx${eventIndex}]`);
      extraIndex += 1;
    }
  }

  if (mixLabels.length === 0) {
    filterParts.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1,atrim=0:${totalDurationSec.toFixed(3)}[outa]`);
  } else {
    filterParts.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1,atrim=0:${totalDurationSec.toFixed(3)}[narr]`);
    filterParts.push(
      `[narr]${mixLabels.join("")}amix=inputs=${mixLabels.length + 1}:duration=first:dropout_transition=0:normalize=0[outa]`,
    );
  }
  const args = [
    "-y",
    ...inputs.flatMap((input) => ["-i", input]),
    ...extraInputArgs,
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    "[outa]",
    "-c:a",
    "pcm_s16le",
    "-ar",
    "48000",
    params.outputPath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: 180_000 });
}

async function muxManualAudio(params: {
  videoPath: string;
  audioPath: string;
  outputPath: string;
  audioBitrate: string;
}): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-i",
    params.videoPath,
    "-i",
    params.audioPath,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    params.audioBitrate,
    "-shortest",
    params.outputPath,
  ], { timeout: 180_000 });
}

function assetUrlToParts(url: string | undefined | null): string[] | null {
  if (!url) {
    return null;
  }
  const normalized = url.startsWith("/assets/")
    ? url.slice("/assets/".length)
    : url.startsWith("assets/")
      ? url.slice("assets/".length)
      : null;
  if (!normalized) {
    return null;
  }
  return normalized
    .split("/")
    .map((part) => decodeURIComponent(part))
    .filter(Boolean);
}

const CHARACTER_ASSET_CANDIDATES = [
  "peter.png",
  "peter.webp",
  "peter.jpg",
  "peter.jpeg",
  "stewie.png",
  "stewie.webp",
  "stewie.jpg",
  "stewie.jpeg",
];

function isOptionalCharacterAssetParts(parts: string[]): boolean {
  const filename = parts.at(-1)?.toLowerCase();
  return Boolean(filename && CHARACTER_ASSET_CANDIDATES.includes(filename));
}

function collectReferencedPublicAssets(props: MainCompositionInputProps): string[][] {
  const assets: string[][] = [
    ["sfx", "transition-pop.mp3"],
    ["peter.png"],
    ["stewie.png"],
    openingFramePartsForProps(props),
  ];
  // Brand assets referenced via staticFile in component code (e.g.
  // DapitalBrandLayer's logo) never appear in props and must be synced into
  // the bundle manually; playbooks list them as [dir, file] pairs.
  const bundleAssets = loadBrandPlaybook(props.companyId)?.bundleAssets ??
    (props.companyId === "dapital" ? [["dapital", "Logo_Light.png"] as [string, string]] : []);
  for (const [dir, file] of bundleAssets) {
    assets.push([dir, file]);
  }
  for (const filename of CHARACTER_ASSET_CANDIDATES) {
    assets.push([filename], [props.companyAssetFolder, filename]);
  }
  if (props.visualStyle?.stewieAssetFile) {
    assets.push(props.visualStyle.stewieAssetFile.split("/").filter(Boolean));
  }

  for (const segment of props.segments) {
    for (const broll of segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : []) {
      const brollParts = assetUrlToParts(broll.url);
      if (brollParts) assets.push(brollParts);
    }
  }
  const musicParts = assetUrlToParts(props.musicBed?.assetPath);
  if (musicParts) assets.push(musicParts);
  for (const event of props.sfxEvents ?? []) {
    const sfxParts = assetUrlToParts(event.assetPath);
    if (sfxParts) assets.push(sfxParts);
  }

  const seen = new Set<string>();
  return assets.filter((parts) => {
    if (
      parts.length === 0 ||
      parts.some((part) => part === "." || part === ".." || path.isAbsolute(part))
    ) {
      return false;
    }
    const key = parts.join("/");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function syncReferencedGeneratedAssets(
  props: MainCompositionInputProps,
  bundleUrl: string,
): Promise<void> {
  const dstGenDir = path.join(bundleUrl, "public", "generated");
  await mkdir(dstGenDir, { recursive: true });

  for (const parts of collectReferencedGeneratedAssets(props)) {
    const source = resolveGeneratedPath(parts);
    if (!source) {
      throw new Error(`Generated asset path is unsafe: ${parts.join("/")}`);
    }
    await stat(source);
    const destination = path.join(dstGenDir, ...parts);
    if (path.resolve(source) === path.resolve(destination)) {
      continue;
    }
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFileWithStreamFallback(source, destination);
  }
}

async function copyFileWithStreamFallback(
  source: string,
  destination: string,
): Promise<void> {
  try {
    await copyFile(source, destination);
  } catch (error) {
    const code = error instanceof Error && "code" in error
      ? String(error.code)
      : "";
    if (!["EPERM", "EXDEV", "EINVAL"].includes(code)) {
      throw error;
    }
    await pipeline(createReadStream(source), createWriteStream(destination));
  }
}

async function syncReferencedPublicAssets(
  props: MainCompositionInputProps,
  bundleUrl: string,
): Promise<void> {
  const srcAssetsDir = path.join(process.cwd(), "public", "assets");
  const dstAssetsDir = path.join(bundleUrl, "public", "assets");
  await mkdir(dstAssetsDir, { recursive: true });

  const copyPublicAsset = async (parts: string[]): Promise<void> => {
    const source = path.join(srcAssetsDir, ...parts);
    const destination = path.join(dstAssetsDir, ...parts);
    await stat(source);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFileWithStreamFallback(source, destination);
  };

  await Promise.all([
    ["peter.png"],
    ["stewie.png"],
    ["sfx", "transition-pop.mp3"],
    openingFramePartsForProps(props),
  ].map((parts) => copyPublicAsset(parts)));

  for (const parts of collectReferencedPublicAssets(props)) {
    try {
      await copyPublicAsset(parts);
    } catch (error) {
      if (isOptionalCharacterAssetParts(parts)) {
        continue;
      }
      throw error;
    }
  }
}

export async function POST(req: Request) {
  let body: RenderRequestBody = {};
  try {
    body = (await req.json()) as RenderRequestBody;
  } catch {
  }

  const company = resolveCompanyConfig(body.companyId);
  if (!company) {
    return Response.json(
      { error: companyIdErrorMessage() },
      { status: 400 },
    );
  }

  if (!isSafeVariantId(body.variantId)) {
    return Response.json(
      { error: "`variantId` must be a lowercase slug." },
      { status: 400 },
    );
  }
  const variantId = body.variantId;

  const quality = body.quality === "draft" ? "draft" : "final";
  const analysisMode = body.analysisMode === "fast" ? "fast" : "full";
  const requestedRenderConcurrency =
    typeof body.renderConcurrency === "number" && Number.isFinite(body.renderConcurrency)
      ? Math.max(1, Math.min(CPU_COUNT, Math.floor(body.renderConcurrency)))
      : null;
  const effectiveRenderConcurrency = requestedRenderConcurrency ?? RENDER_CONCURRENCY;
  const reuseExistingRender = body.reuseExistingRender === true;
  const renderScope = parseRenderScope(body);
  const inputPropsPath = getGeneratedPropsPath(company.id, variantId);
  const outputPath = getGeneratedRenderPath(company.id, variantId, renderScope);
  // The render runs on the same VPS as Next. A proxied request may arrive with
  // an externally-forced https scheme while its rewritten host is localhost;
  // using that origin makes Chromium request https://localhost:3000 from a
  // plain-HTTP listener and fail with EPROTO. Keep renderer asset reads local.
  const renderAssetOrigin = (
    process.env.RENDER_ASSET_BASE_URL?.trim() ||
    `http://127.0.0.1:${process.env.PORT?.trim() || "3000"}`
  ).replace(/\/+$/, "");

  let inputPropsStats;
  try {
    inputPropsStats = await stat(inputPropsPath);
  } catch {
    return Response.json(
      { error: `Generate variant ${body.variantId} first — no props found.` },
      { status: 400 },
    );
  }

  if (g.__remotionIsRendering) {
    const lockAgeMs =
      typeof g.__remotionRenderStartedAt === "number"
        ? Date.now() - g.__remotionRenderStartedAt
        : Number.POSITIVE_INFINITY;
    if (lockAgeMs <= RENDER_LOCK_STALE_MS) {
      return Response.json(
        { error: "A render is already in progress." },
        { status: 409 },
      );
    }
    console.warn(
      `[render] Clearing stale render lock after ${
        Number.isFinite(lockAgeMs) ? Math.round(lockAgeMs / 1000) : "unknown"
      }s.`,
    );
  }

  g.__remotionIsRendering = true;
  g.__remotionRenderStartedAt = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      req.signal.addEventListener("abort", () => {
        closed = true;
      });
      const send = (event: string, data: unknown): boolean => {
        if (closed) {
          return false;
        }
        try {
          controller.enqueue(encodeSse(event, data));
          return true;
        } catch {
          closed = true;
          return false;
        }
      };
      const close = () => {
        if (closed) {
          return;
        }
        closed = true;
        try {
          controller.close();
        } catch {
        }
      };

      try {
        const existingOutputStats = reuseExistingRender
          ? await stat(outputPath).catch(() => null)
          : null;
        const rawInputProps = await loadInputProps(inputPropsPath);
        if (rawInputProps.companyId !== company.id) {
          throw new Error(
            `Generated props belong to ${rawInputProps.companyId}, not ${company.id}.`,
          );
        }
        const companyInputProps = normalizeInputPropsForCompany(rawInputProps, company);
        const backgroundSafeProps = await repairDisabledRenderBackground(companyInputProps, variantId);
        let inputProps = normalizeBrollCaptionLayout(
          repairFrameCaptionTimelines(backgroundSafeProps),
        );
        if (body.disableAudio === true || body.disableSfx === true) {
          inputProps = {
            ...inputProps,
            disableAudio: body.disableAudio === true ? true : inputProps.disableAudio,
            disableSfx: body.disableSfx === true ? true : inputProps.disableSfx,
          };
        }
        const renderWarnings: Array<{ code: string; message: string }> = [];
        inputProps = await normalizeGifBrollForRender(inputProps);
        const persistedContractBinding = buildPersistedCompositionContractBindingAudit(
          inputProps,
          company.id,
        );
        const contractBound = persistedContractBinding !== undefined;
        if (persistedContractBinding && !persistedContractBinding.bindingValid) {
          throw new Error(
            `Persisted render props are not bound to their authoritative visual contract: ${
              persistedContractBinding.issues.join(" ") || "contract audit missing"
            }`,
          );
        }
        if (canReuseExistingRender({
          reuseExistingRender,
          inputPropsMtimeMs: inputPropsStats.mtimeMs,
          outputStats: existingOutputStats,
        })) {
          const reusableOutputStats = existingOutputStats!;
          send("progress", { progress: 1, stage: "using existing MP4" });
          const renderedAt = new Date(reusableOutputStats.mtime).toISOString();
          const postText = await writeRenderedPostTextFile({
            companyId: company.id,
            variantId,
            scope: renderScope,
            title: typeof body.title === "string" ? body.title : undefined,
            keyword: typeof body.keyword === "string" ? body.keyword : undefined,
            script: typeof body.script === "string" ? body.script : undefined,
            caption: typeof body.caption === "string" ? body.caption : undefined,
            dmTemplate: typeof body.dmTemplate === "string" ? body.dmTemplate : undefined,
            sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
            renderedAt,
          });
          const fps = await probeVideoFps(outputPath);
          scheduleTwelveLabsGate({
            companyId: company.id,
            variantId,
            renderScope,
            videoPath: outputPath,
            inputProps,
          });
          const scopeQuery = renderScope === "smoke" ? "&scope=smoke" : "";
          send("done", {
            sizeBytes: reusableOutputStats.size,
            fps,
            warnings: [],
            cached: true,
            analysisMode,
            renderScope,
            visualStyle: inputProps.visualStyle,
            postTextUrl: `/api/render/file?companyId=${encodeURIComponent(
              company.id,
            )}&variantId=${encodeURIComponent(variantId)}&format=text${scopeQuery}`,
            videoFilename: postText.videoFilename,
            keyword: postText.keyword,
          });
          return;
        }

        let mediaPreflight = await preflightRenderMedia(inputProps);
        if (!mediaPreflight.ok) {
          const blockingIssues = mediaPreflight.issues.filter((issue) => issue.kind !== "broll");
          const skippedBrollIssues = mediaPreflight.issues.filter((issue) => issue.kind === "broll");
          if (!contractBound && blockingIssues.length === 0 && skippedBrollIssues.length > 0) {
            inputProps = dropFailedBrollRefs(inputProps, skippedBrollIssues);
            renderWarnings.push({
              code: "broll_preflight_skipped",
              message: `Skipped ${skippedBrollIssues.length} invalid B-roll asset${skippedBrollIssues.length === 1 ? "" : "s"} instead of blocking the render.`,
            });
            mediaPreflight = await preflightRenderMedia(inputProps);
          }
        }
        if (!mediaPreflight.ok) {
          const detail = mediaPreflight.issues
            .slice(0, 4)
            .map((issue) =>
              [
                issue.kind,
                issue.lineNumber ? `line ${issue.lineNumber}` : null,
                issue.title ? `"${issue.title}"` : null,
                issue.message,
              ].filter(Boolean).join(" · "),
            )
            .join(" ");
          throw new Error(`Render media preflight failed: ${detail}`);
        }
        const manualAudioInputProps = inputProps;
        inputProps = absolutizeGeneratedAssetUrls(inputProps, renderAssetOrigin);

        const bundleKey = await getRemotionBundleKey();
        if (
          !g.__remotionBundleUrl ||
          g.__remotionBundleKey !== bundleKey ||
          !(await remotionBundleExists(g.__remotionBundleUrl))
        ) {
          send("progress", { progress: 0, stage: "bundling" });
          g.__remotionBundleUrl = await bundle({
            entryPoint: ENTRY_POINT,
            webpackOverride: (current) => ({
              ...current,
              resolve: {
                ...current.resolve,
                alias: {
                  ...(current.resolve?.alias ?? {}),
                  "@": process.cwd(),
                },
              },
            }),
          });
          g.__remotionBundleKey = bundleKey;
        }

        // Sync only the generated assets referenced by this render. Copying the
        // full output folder gets slower as the video library grows and was a
        // common source of Remotion setup timeouts.
        send("progress", { progress: 0.01, stage: "syncing assets" });
        await mkdir(GENERATED_DIR, { recursive: true });
        await syncReferencedPublicAssets(inputProps, g.__remotionBundleUrl!);
        await syncReferencedGeneratedAssets(inputProps, g.__remotionBundleUrl!);

        send("progress", { progress: 0.02, stage: "selecting" });
        let composition = await selectComposition({
          serveUrl: g.__remotionBundleUrl,
          id: COMPOSITION_ID,
          inputProps,
        });

        send("progress", { progress: 0.05, stage: "rendering" });
        let lastRenderProgressBucket = -1;
        let lastRenderProgressStage = "";
        await mkdir(path.dirname(outputPath), { recursive: true });
        const audioBitrate = quality === "draft" ? "128k" : "192k";
        const renderOnce = async (params: {
          renderProps: MainCompositionInputProps;
          outputLocation: string;
          muted: boolean;
        }): Promise<void> => {
          await renderMedia({
            composition,
            serveUrl: g.__remotionBundleUrl!,
            codec: "h264",
            pixelFormat: "yuv420p",
            imageFormat: "jpeg",
            outputLocation: params.outputLocation,
            inputProps: params.renderProps,
            overwrite: true,
            jpegQuality: quality === "draft" ? 60 : 90,
            scale: quality === "draft" ? DRAFT_RENDER_SCALE : 1,
            x264Preset: quality === "draft" ? "ultrafast" : "veryfast",
            crf: quality === "draft" ? DRAFT_RENDER_CRF : FINAL_RENDER_CRF,
            audioBitrate,
            muted: params.muted,
            everyNthFrame: 1,
            concurrency: effectiveRenderConcurrency,
            timeoutInMilliseconds: 180_000,
            onProgress: ({ progress, stitchStage }) => {
              const normalizedProgress = 0.05 + progress * 0.95;
              const stage = stitchStage === "muxing" ? "muxing" : "rendering";
              const progressBucket = Math.floor(normalizedProgress * 100);
              if (
                stage === lastRenderProgressStage &&
                progressBucket < 100 &&
                progressBucket < lastRenderProgressBucket + 3
              ) {
                return;
              }
              lastRenderProgressBucket = progressBucket;
              lastRenderProgressStage = stage;
              send("progress", {
                progress: normalizedProgress,
                stage,
              });
            },
          });
        };

        const renderWithManualAudioMux = async (warningCode: string, warningMessage: string): Promise<void> => {
          const baseName = path.basename(outputPath, path.extname(outputPath));
          const mutedOutputPath = path.join(path.dirname(outputPath), `.${baseName}.muted-video.mp4`);
          const manualAudioPath = path.join(path.dirname(outputPath), `.${baseName}.manual-audio.wav`);
          const mutedRenderProps = absolutizeGeneratedAssetUrls(
            await prepareNoAudioVideoAssetsForRender({
              ...manualAudioInputProps,
              disableAudio: true,
              disableSfx: true,
            }),
            renderAssetOrigin,
          );
          if (!(await remotionBundleExists(g.__remotionBundleUrl))) {
            g.__remotionBundleUrl = undefined;
            g.__remotionBundleKey = undefined;
            send("progress", { progress: 0, stage: "rebundling fallback" });
            g.__remotionBundleUrl = await bundle({
              entryPoint: ENTRY_POINT,
              webpackOverride: (current) => ({
                ...current,
                resolve: {
                  ...current.resolve,
                  alias: {
                    ...(current.resolve?.alias ?? {}),
                    "@": process.cwd(),
                  },
                },
              }),
            });
            g.__remotionBundleKey = bundleKey;
          }
          await syncReferencedPublicAssets(mutedRenderProps, g.__remotionBundleUrl!);
          await syncReferencedGeneratedAssets(mutedRenderProps, g.__remotionBundleUrl!);
          composition = await selectComposition({
            serveUrl: g.__remotionBundleUrl!,
            id: COMPOSITION_ID,
            inputProps: mutedRenderProps,
          });
          send("progress", { progress: 0.05, stage: "rendering muted fallback" });
          lastRenderProgressBucket = -1;
          lastRenderProgressStage = "";
          await renderOnce({
            renderProps: mutedRenderProps,
            outputLocation: mutedOutputPath,
            muted: true,
          });
          send("progress", { progress: 0.965, stage: "manual audio mix" });
          await buildManualNarrationAudio({
            inputProps: manualAudioInputProps,
            outputPath: manualAudioPath,
          });
          send("progress", { progress: 0.975, stage: "manual audio mux" });
          await muxManualAudio({
            videoPath: mutedOutputPath,
            audioPath: manualAudioPath,
            outputPath,
            audioBitrate,
          });
          renderWarnings.push({
            code: warningCode,
            message: warningMessage,
          });
        };

        if (body.forceManualAudioMux === true) {
          await renderWithManualAudioMux(
            "manual_audio_mux_forced",
            "Render request used muted video plus deterministic ffmpeg narration mux.",
          );
        } else {
          try {
            await renderOnce({
              renderProps: inputProps,
              outputLocation: outputPath,
              muted: body.disableAudio === true,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (body.disableAudio === true || !isRemotionAudioTempFailure(message)) {
              throw error;
            }
            await renderWithManualAudioMux(
              "manual_audio_mux",
              "Remotion audio temp rendering failed, so the render used muted video plus deterministic ffmpeg narration mux.",
            );
          }
        }

        const { size } = await stat(outputPath);
        const fps = await probeVideoFps(outputPath);
        const durationSec = await probeVideoDuration(outputPath);
        let frameQa: { qa: RenderFrameQa; posterUrl?: string };
        if (analysisMode === "full") {
          send("progress", { progress: 0.98, stage: "frame QA" });
          frameQa = await analyzeRenderedFrames({
            outputPath,
            companyId: company.id,
            variantId,
            durationSec,
          });
        } else {
          send("progress", { progress: 0.98, stage: "finalizing" });
          frameQa = {
            qa: {
              qaScore: 0,
              issues: [],
              notes: "Post-render frame QA skipped for fast Studio download.",
              sampledFrames: [],
            },
          };
        }
        frameQa = applyDapitalRenderGate(frameQa, inputProps);
        const warnings: Array<{ code: string; message: string }> = [...renderWarnings];
        if (typeof fps === "number" && fps < MIN_ACCEPTABLE_RENDER_FPS) {
          warnings.push({
            code: "render_fps_warning",
            message: `Rendered at ${fps.toFixed(2)}fps; expected 30fps.`,
          });
        }
        if (
          (analysisMode === "full" && frameQa.qa.qaScore < 70) ||
          // [render-gate:*] issues only exist for companies whose deterministic
          // render gate is applicable (dapital + playbook companies), so gate
          // errors escalate to a warning for all of them.
          frameQa.qa.issues.some((issue) => issue.startsWith("[render-gate:error]"))
        ) {
          warnings.push({
            code: "render_frame_qa_warning",
            message: `Render frame QA score ${frameQa.qa.qaScore}: ${frameQa.qa.issues.slice(0, 2).join(" ") || frameQa.qa.notes}`,
          });
        }
        let neuralVirality: NeuralViralityReport | undefined;
        if (analysisMode === "full") {
          send("progress", { progress: 0.985, stage: "neural scoring" });
          try {
            neuralVirality = await scoreRenderedVideoNeuralVirality({
              videoPath: outputPath,
              script: typeof body.script === "string" ? body.script : "",
              metadata: {
                renderId: variantId,
                companyId: company.id,
                variantId,
                renderScope,
                durationSec,
                title: typeof body.title === "string" ? body.title : undefined,
                sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
              },
            });
            if (
              neuralVirality?.status === "completed" &&
              neuralVirality.viralCandidate === false
            ) {
              warnings.push({
                code: "neural_virality_warning",
                message: `Neural virality score ${neuralVirality.score ?? "unknown"} (${neuralVirality.viralBand}); below viral-ready threshold ${neuralVirality.threshold}.`,
              });
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            warnings.push({
              code: "neural_virality_failed",
              message: `Neural virality scoring failed: ${message}`,
            });
          }
        }
        if (renderScope === "production") {
          recordCreativeUsage({
            companyId: company.id,
            variantId,
            visualStyle: inputProps.visualStyle,
          });
        }
        const renderedAt = new Date().toISOString();
        const postText = await writeRenderedPostTextFile({
          companyId: company.id,
          variantId,
          scope: renderScope,
          title: typeof body.title === "string" ? body.title : undefined,
          keyword: typeof body.keyword === "string" ? body.keyword : undefined,
          script: typeof body.script === "string" ? body.script : undefined,
          caption: typeof body.caption === "string" ? body.caption : undefined,
          dmTemplate: typeof body.dmTemplate === "string" ? body.dmTemplate : undefined,
          sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
          renderedAt,
        });
        scheduleTwelveLabsGate({
          companyId: company.id,
          variantId,
          renderScope,
          videoPath: outputPath,
          inputProps,
        });
        const scopeQuery = renderScope === "smoke" ? "&scope=smoke" : "";
        send("done", {
          sizeBytes: size,
          fps,
          warnings,
          posterUrl: frameQa.posterUrl,
          renderFrameQa: frameQa.qa,
          neuralVirality,
          analysisMode,
          renderScope,
          visualStyle: inputProps.visualStyle,
          postTextUrl: `/api/render/file?companyId=${encodeURIComponent(
            company.id,
          )}&variantId=${encodeURIComponent(variantId)}&format=text${scopeQuery}`,
          videoFilename: postText.videoFilename,
          keyword: postText.keyword,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);
        if (isBundlerServiceFailure(message)) {
          g.__remotionBundleUrl = undefined;
          g.__remotionBundleKey = undefined;
        }
        send("error", { message });
      } finally {
        g.__remotionIsRendering = false;
        g.__remotionRenderStartedAt = undefined;
        close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
