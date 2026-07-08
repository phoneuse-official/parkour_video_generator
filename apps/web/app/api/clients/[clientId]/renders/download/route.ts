import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";

import { isExclusiveBatchClientId, readClientBatchRun } from "@/lib/dapitalClientBatch";
import { GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import { productionWorkerBaseUrl } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";
import { WORKER_PROXY_TOKEN_HEADER } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

type RouteContext = {
  params: Promise<{ clientId: string }>;
};

type TarFile = {
  sourcePath?: string;
  sourceUrl?: string;
  archiveName: string;
  size: number;
  mtime: Date;
};

type RemoteRender = {
  file: string;
  url: string;
  number: number | null;
  sizeBytes: number;
  modifiedAt: string;
};

function sanitizeArchiveName(value: string): string {
  return (
    value
      .replace(/\\/g, "/")
      .split("/")
      .filter(Boolean)
      .join("-")
      .replace(/[\r\n"]/g, "")
      .replace(/[^\x20-\x7E]/g, "")
      .slice(0, 96) || "video.mp4"
  );
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, "0").slice(-(length - 1)) + "\0";
}

function tarHeader(file: TarFile): Uint8Array {
  const header = Buffer.alloc(512, 0);
  const name = sanitizeArchiveName(file.archiveName);
  header.write(name, 0, Math.min(Buffer.byteLength(name), 100), "utf8");
  header.write(octal(0o644, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(file.size, 12), 124, 12, "ascii");
  header.write(octal(Math.floor(file.mtime.getTime() / 1000), 12), 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  header.write("parkourforge", 265, 11, "ascii");
  header.write("parkourforge", 297, 11, "ascii");
  let checksum = 0;
  for (const byte of header) {
    checksum += byte;
  }
  header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function tarPadding(size: number): Uint8Array | null {
  const remainder = size % 512;
  return remainder === 0 ? null : Buffer.alloc(512 - remainder, 0);
}

function remoteHeaders(): Headers {
  const headers = new Headers();
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) {
    headers.set(WORKER_PROXY_TOKEN_HEADER, token);
  }
  return headers;
}

async function fetchRemoteJson<T>(remoteBase: string, pathname: string): Promise<T> {
  const response = await fetch(new URL(pathname, `${remoteBase}/`), {
    cache: "no-store",
    headers: remoteHeaders(),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok === false) {
    throw new Error(payload?.error ?? `Remote render host returned HTTP ${response.status}.`);
  }
  return payload as T;
}

async function collectRemoteRenderFiles(clientId: string, request: NextRequest, remoteBase: string): Promise<TarFile[]> {
  const runId = request.nextUrl.searchParams.get("runId")?.trim();
  const rendersPayload = await fetchRemoteJson<{ ok: true; renders?: RemoteRender[] }>(
    remoteBase,
    `/api/clients/${encodeURIComponent(clientId)}/renders`,
  );
  let renders = rendersPayload.renders ?? [];
  if (runId) {
    const runPayload = await fetchRemoteJson<{
      ok: true;
      run?: { params?: { start?: number; limit?: number } };
    }>(remoteBase, `/api/clients/${encodeURIComponent(clientId)}/batch?runId=${encodeURIComponent(runId)}`);
    const start = runPayload.run?.params?.start;
    const limit = runPayload.run?.params?.limit;
    if (typeof start === "number" && typeof limit === "number") {
      const numbers = new Set(Array.from({ length: limit }, (_, index) => start + index));
      renders = renders.filter((render) => render.number !== null && numbers.has(render.number));
    } else {
      renders = [];
    }
  } else {
    const limit = Math.max(1, Math.min(200, Number(request.nextUrl.searchParams.get("limit") ?? 120) || 120));
    renders = renders.slice(0, limit);
  }
  return renders
    .filter((render) => render.url && render.sizeBytes > 0)
    .map((render) => ({
      sourceUrl: render.url,
      archiveName: render.file,
      size: render.sizeBytes,
      mtime: new Date(render.modifiedAt),
    }))
    .sort((left, right) => left.archiveName.localeCompare(right.archiveName));
}

async function collectLocalRenderFiles(clientId: string, request: NextRequest): Promise<TarFile[]> {
  const runId = request.nextUrl.searchParams.get("runId")?.trim();
  const files: TarFile[] = [];
  if (runId) {
    const run = await readClientBatchRun(clientId, runId);
    for (const output of run.outputs) {
      if (!output.videoPath) continue;
      const info = await stat(output.videoPath).catch(() => null);
      if (!info || info.size <= 0) continue;
      files.push({
        sourcePath: output.videoPath,
        archiveName: path.basename(output.videoPath),
        size: info.size,
        mtime: info.mtime,
      });
    }
    return files.sort((left, right) => left.archiveName.localeCompare(right.archiveName));
  }

  const entries = await readdir(GENERATED_RENDERS_DIR).catch(() => []);
  const limit = Math.max(1, Math.min(200, Number(request.nextUrl.searchParams.get("limit") ?? 120) || 120));
  const mp4s = entries
    .filter((file) => file.startsWith(`${clientId}-`) && /\.mp4$/i.test(file))
    .filter((file) => !/\.(vetoed|aivideo[\w-]*)\.mp4$/i.test(file) && !file.includes(".mp4."))
    .sort()
    .slice(-limit);
  for (const file of mp4s) {
    const sourcePath = path.join(GENERATED_RENDERS_DIR, file);
    const info = await stat(sourcePath).catch(() => null);
    if (!info || info.size <= 0) continue;
    files.push({
      sourcePath,
      archiveName: file,
      size: info.size,
      mtime: info.mtime,
    });
  }
  return files.sort((left, right) => left.archiveName.localeCompare(right.archiveName));
}

function contentDisposition(filename: string): string {
  return `attachment; filename="${filename.replace(/[\r\n"]/g, "").replace(/[\\/]/g, "-")}"`;
}

async function streamFileContent(file: TarFile, controller: ReadableStreamDefaultController<Uint8Array>, signal: AbortSignal) {
  if (file.sourcePath) {
    const source = createReadStream(file.sourcePath);
    signal.addEventListener("abort", () => source.destroy(), { once: true });
    for await (const chunk of source) {
      controller.enqueue(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk));
    }
    return;
  }
  if (!file.sourceUrl) {
    throw new Error(`No source for ${file.archiveName}`);
  }
  const response = await fetch(file.sourceUrl, { cache: "no-store", signal });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to fetch ${file.archiveName} from render host (HTTP ${response.status}).`);
  }
  const reader = response.body.getReader();
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    controller.enqueue(chunk.value);
  }
}

function tarStream(files: TarFile[], signal: AbortSignal): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const file of files) {
          if (signal.aborted) break;
          controller.enqueue(tarHeader(file));
          await streamFileContent(file, controller, signal);
          const padding = tarPadding(file.size);
          if (padding) {
            controller.enqueue(padding);
          }
        }
        controller.enqueue(Buffer.alloc(1024, 0));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
}

export async function GET(request: NextRequest, context: RouteContext) {
  const { clientId } = await context.params;
  if (!isExclusiveBatchClientId(clientId)) {
    return NextResponse.json({ ok: false, error: `Unsupported exclusive client: ${clientId}` }, { status: 400 });
  }

  const remoteBase = productionWorkerBaseUrl();
  const denied = remoteBase ? null : requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  const files = remoteBase
    ? await collectRemoteRenderFiles(clientId, request, remoteBase)
    : await collectLocalRenderFiles(clientId, request);
  if (files.length === 0) {
    return NextResponse.json({ ok: false, error: "No finished videos found for this download." }, { status: 404 });
  }
  const bytes = files.reduce((sum, file) => sum + 512 + file.size + (tarPadding(file.size)?.byteLength ?? 0), 1024);
  const runId = request.nextUrl.searchParams.get("runId")?.trim();
  const filename = `${clientId}-${runId || "finished-videos"}-${files.length}-videos.tar`;
  return new Response(tarStream(files, request.signal), {
    headers: {
      "Content-Type": "application/x-tar",
      "Content-Length": String(bytes),
      "Content-Disposition": contentDisposition(filename),
      "Cache-Control": "no-store",
    },
  });
}
