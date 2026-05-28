import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { getCompanyConfig } from "@/config/brand";
import { repairFrameCaptionTimelines } from "@/lib/toFrameSegments";
import {
  GENERATED_DIR,
  getGeneratedPropsPath,
  getGeneratedRenderPath,
  resolveGeneratedPath,
} from "@/lib/generatedPaths";
import { writeRenderedPostTextFile } from "@/lib/renderPostText";
import {
  isSelectedBackgroundVideo,
  type MainCompositionInputProps,
} from "@/lib/types";
import { recordCreativeUsage } from "@/lib/creativeUsageStore";
import { isSafeVariantId } from "@/lib/variant";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 600;

const ENTRY_POINT = path.join(process.cwd(), "remotion", "index.ts");
const COMPOSITION_ID = "Main";
const RENDER_CONCURRENCY = Math.max(1, Math.min(4, os.cpus().length - 1));
const DRAFT_RENDER_SCALE = 0.85;
const DRAFT_RENDER_CRF = 25;
const FINAL_RENDER_CRF = 20;
const MIN_ACCEPTABLE_RENDER_FPS = 29.5;
const execFileAsync = promisify(execFile);

type G = typeof globalThis & {
  __remotionBundleUrl?: string;
  __remotionBundleKey?: string;
  __remotionIsRendering?: boolean;
};

const g = globalThis as G;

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
  company: ReturnType<typeof getCompanyConfig>,
): MainCompositionInputProps {
  if (!company) {
    return props;
  }
  return {
    ...props,
    companyId: company.id,
    companyAssetFolder: company.assetFolder,
  };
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
    const brollParts = generatedUrlToParts(segment.broll?.url);
    if (brollParts) assets.push(brollParts);
  }
  const backgroundParts = generatedUrlToParts(props.background?.path);
  if (backgroundParts) assets.push(backgroundParts);

  const seen = new Set<string>();
  return assets.filter((parts) => {
    const key = parts.join("/");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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

function collectReferencedPublicAssets(props: MainCompositionInputProps): string[][] {
  const assets: string[][] = [["stewie.png"]];
  assets.push([
    props.companyAssetFolder,
    props.companyAssetFolder === "luel" ? "peter.png" : "peter.jpg",
  ]);

  for (const segment of props.segments) {
    const brollParts = assetUrlToParts(segment.broll?.url);
    if (brollParts) assets.push(brollParts);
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
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
}

async function syncReferencedPublicAssets(
  props: MainCompositionInputProps,
  bundleUrl: string,
): Promise<void> {
  const srcAssetsDir = path.join(process.cwd(), "public", "assets");
  const dstAssetsDir = path.join(bundleUrl, "public", "assets");
  await mkdir(dstAssetsDir, { recursive: true });

  for (const parts of collectReferencedPublicAssets(props)) {
    const source = path.join(srcAssetsDir, ...parts);
    const destination = path.join(dstAssetsDir, ...parts);
    await stat(source);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
}

export async function POST(req: Request) {
  let body: {
    companyId?: unknown;
    variantId?: unknown;
    quality?: "draft" | "final";
    title?: unknown;
    keyword?: unknown;
    script?: unknown;
    caption?: unknown;
    dmTemplate?: unknown;
    sourceUrl?: unknown;
  } = {};
  try {
    body = (await req.json()) as {
      companyId?: unknown;
      variantId?: unknown;
      quality?: "draft" | "final";
      title?: unknown;
      keyword?: unknown;
      script?: unknown;
      caption?: unknown;
      dmTemplate?: unknown;
      sourceUrl?: unknown;
    };
  } catch {
  }

  const company = getCompanyConfig(body.companyId);
  if (!company) {
    return Response.json(
      { error: "`companyId` must be one of: interviewcoder, cluely, luel." },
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
  const inputPropsPath = getGeneratedPropsPath(company.id, variantId);
  const outputPath = getGeneratedRenderPath(company.id, variantId);

  try {
    await stat(inputPropsPath);
  } catch {
    return Response.json(
      { error: `Generate variant ${body.variantId} first — no props found.` },
      { status: 400 },
    );
  }

  if (g.__remotionIsRendering) {
    return Response.json(
      { error: "A render is already in progress." },
      { status: 409 },
    );
  }

  g.__remotionIsRendering = true;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encodeSse(event, data));
      };

      try {
        const rawInputProps = await loadInputProps(inputPropsPath);
        if (rawInputProps.companyId !== company.id) {
          throw new Error(
            `Generated props belong to ${rawInputProps.companyId}, not ${company.id}.`,
          );
        }
        const inputProps = repairFrameCaptionTimelines(
          normalizeInputPropsForCompany(rawInputProps, company),
        );

        const bundleKey = await getRemotionBundleKey();
        if (!g.__remotionBundleUrl || g.__remotionBundleKey !== bundleKey) {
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

        const envVariables = {
          NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
        };

        send("progress", { progress: 0.02, stage: "selecting" });
        const composition = await selectComposition({
          serveUrl: g.__remotionBundleUrl,
          id: COMPOSITION_ID,
          inputProps,
          envVariables,
        });

        send("progress", { progress: 0.05, stage: "rendering" });
        await mkdir(path.dirname(outputPath), { recursive: true });
        await renderMedia({
          composition,
          serveUrl: g.__remotionBundleUrl,
          codec: "h264",
          pixelFormat: "yuv420p",
          imageFormat: "jpeg",
          outputLocation: outputPath,
          inputProps,
          envVariables,
          overwrite: true,
          jpegQuality: quality === "draft" ? 60 : 90,
          scale: quality === "draft" ? DRAFT_RENDER_SCALE : 1,
          x264Preset: quality === "draft" ? "ultrafast" : "veryfast",
          crf: quality === "draft" ? DRAFT_RENDER_CRF : FINAL_RENDER_CRF,
          audioBitrate: quality === "draft" ? "128k" : "192k",
          everyNthFrame: 1,
          concurrency: RENDER_CONCURRENCY,
          timeoutInMilliseconds: 180_000,
          onProgress: ({ progress, stitchStage }) => {
            send("progress", {
              progress: 0.05 + progress * 0.95,
              stage: stitchStage === "muxing" ? "muxing" : "rendering",
            });
          },
        });

        const { size } = await stat(outputPath);
        const fps = await probeVideoFps(outputPath);
        const warnings =
          typeof fps === "number" && fps < MIN_ACCEPTABLE_RENDER_FPS
            ? [
                {
                  code: "render_fps_warning",
                  message: `Rendered at ${fps.toFixed(2)}fps; expected 30fps.`,
                },
              ]
            : [];
        recordCreativeUsage({
          companyId: company.id,
          variantId,
          visualStyle: inputProps.visualStyle,
        });
        const renderedAt = new Date().toISOString();
        const postText = await writeRenderedPostTextFile({
          companyId: company.id,
          variantId,
          title: typeof body.title === "string" ? body.title : undefined,
          keyword: typeof body.keyword === "string" ? body.keyword : undefined,
          script: typeof body.script === "string" ? body.script : undefined,
          caption: typeof body.caption === "string" ? body.caption : undefined,
          dmTemplate: typeof body.dmTemplate === "string" ? body.dmTemplate : undefined,
          sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
          renderedAt,
        });
        send("done", {
          sizeBytes: size,
          fps,
          warnings,
          visualStyle: inputProps.visualStyle,
          postTextUrl: `/api/render/file?companyId=${encodeURIComponent(
            company.id,
          )}&variantId=${encodeURIComponent(variantId)}&format=text`,
          videoFilename: postText.videoFilename,
          keyword: postText.keyword,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);
        send("error", { message });
      } finally {
        g.__remotionIsRendering = false;
        controller.close();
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
