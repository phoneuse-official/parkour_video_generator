import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";

import { isExclusiveBatchClientId, readClientBatchRun } from "@/lib/dapitalClientBatch";
import { isExclusivePublishReady } from "@/lib/exclusiveReadyDelivery";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { listReadyRenderArtifactsForCompany } from "@/lib/renderArtifactStore";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const ZERO_BYTES = BigInt(0);
const MAX_TAR_FILE_SIZE = BigInt("8589934591");

type RouteContext = {
  params: Promise<{ clientId: string }>;
};

type LocalTarSource = {
  kind: "local";
  sourcePath: string;
  device: bigint;
  inode: bigint;
  sizeBytes: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};

type OpenLocalTarSource = {
  handle: FileHandle;
  offset: number;
  closePromise?: Promise<void>;
};

type TarFile = {
  source: LocalTarSource;
  archiveName: string;
  size: number;
  mtime: Date;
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

function sameLocalFileIdentity(
  source: Pick<LocalTarSource, "device" | "inode" | "sizeBytes" | "mtimeNs" | "ctimeNs">,
  info: BigIntStats,
): boolean {
  return source.device === info.dev &&
    source.inode === info.ino &&
    source.sizeBytes === info.size &&
    source.mtimeNs === info.mtimeNs &&
    source.ctimeNs === info.ctimeNs;
}

async function closeLocalTarSource(source: OpenLocalTarSource): Promise<void> {
  source.closePromise ??= source.handle.close();
  await source.closePromise;
}

async function inspectLocalTarFile(sourcePath: string, archiveName: string): Promise<TarFile | null> {
  const validated = await lstat(sourcePath, { bigint: true });
  if (!validated.isFile() || validated.size <= ZERO_BYTES) {
    // Availability follows mounted final-path symlinks, but this legacy tar
    // endpoint intentionally opens only a regular inode. Treat a symlink (or
    // reclaimed/empty row) as unavailable instead of turning the request into
    // an uncaught 500.
    return null;
  }
  if (validated.size > MAX_TAR_FILE_SIZE) {
    throw new Error(`Ready render ${archiveName} is too large for the ustar size header.`);
  }
  return {
    source: {
      kind: "local",
      sourcePath,
      device: validated.dev,
      inode: validated.ino,
      sizeBytes: validated.size,
      mtimeNs: validated.mtimeNs,
      ctimeNs: validated.ctimeNs,
    },
    archiveName,
    size: Number(validated.size),
    mtime: validated.mtime,
  };
}

async function openLocalTarSource(file: TarFile): Promise<OpenLocalTarSource> {
  let source: OpenLocalTarSource | undefined;
  try {
    const handle = await open(file.source.sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    source = { handle, offset: 0 };
    const opened = await source.handle.stat({ bigint: true });
    if (!opened.isFile() || opened.size <= ZERO_BYTES) {
      throw new Error(`Ready render ${file.archiveName} must open as a non-empty regular file.`);
    }
    if (opened.size > MAX_TAR_FILE_SIZE) {
      throw new Error(`Ready render ${file.archiveName} is too large for the ustar size header.`);
    }
    if (!sameLocalFileIdentity(file.source, opened)) {
      throw new Error(`Ready render ${file.archiveName} changed while its download was being opened.`);
    }
    return source;
  } catch (error) {
    if (source) {
      try {
        await closeLocalTarSource(source);
      } catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          `Ready render ${file.archiveName} failed validation and its file handle could not be closed.`,
        );
      }
    }
    throw error;
  }
}

async function collectLocalRenderFiles(clientId: string, request: NextRequest): Promise<TarFile[]> {
  const runId = request.nextUrl.searchParams.get("runId")?.trim();
  const files: TarFile[] = [];
  if (runId) {
    const run = await readClientBatchRun(clientId, runId);
    for (const output of run.outputs) {
      if (!output.videoPath || !isExclusivePublishReady(output.publishAuthority)) continue;
      const file = await inspectLocalTarFile(output.videoPath, path.basename(output.videoPath));
      if (file) files.push(file);
    }
    return files.sort((left, right) => left.archiveName.localeCompare(right.archiveName));
  }

  const limit = Math.max(1, Math.min(200, Number(request.nextUrl.searchParams.get("limit") ?? 120) || 120));
  const artifacts = listReadyRenderArtifactsForCompany(clientId).slice(0, limit);
  for (const artifact of artifacts) {
    const sourcePath = path.resolve(artifact.filePath);
    const file = await inspectLocalTarFile(sourcePath, path.basename(sourcePath));
    if (file) files.push(file);
  }
  return files.sort((left, right) => left.archiveName.localeCompare(right.archiveName));
}

function contentDisposition(filename: string): string {
  return `attachment; filename="${filename.replace(/[\r\n"]/g, "").replace(/[\\/]/g, "-")}"`;
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error("Render download was aborted.");
}

function tarStream(files: TarFile[], signal: AbortSignal): ReadableStream<Uint8Array> {
  const streamAbort = new AbortController();
  let phase: "header" | "content" | "padding" | "done" = "header";
  let fileIndex = 0;
  let currentSource: OpenLocalTarSource | undefined;
  let activePull: Promise<void> | undefined;
  let consumerCancelled = false;

  const closeCurrentSource = async (): Promise<void> => {
    const source = currentSource;
    if (!source) return;
    await closeLocalTarSource(source);
    if (currentSource === source) currentSource = undefined;
  };
  const abortFromRequest = () => {
    streamAbort.abort(signal.reason);
    void closeCurrentSource().catch(() => undefined);
  };
  if (signal.aborted) abortFromRequest();
  else signal.addEventListener("abort", abortFromRequest, { once: true });

  const pullOne = async (controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> => {
    try {
      while (phase !== "done") {
        throwIfAborted(streamAbort.signal);
        const file = files[fileIndex];
        if (!file) {
          controller.enqueue(Buffer.alloc(1024, 0));
          phase = "done";
          signal.removeEventListener("abort", abortFromRequest);
          controller.close();
          return;
        }

        if (phase === "header") {
          phase = "content";
          controller.enqueue(tarHeader(file));
          return;
        }

        if (phase === "content") {
          currentSource ??= await openLocalTarSource(file);
          const source = currentSource;
          throwIfAborted(streamAbort.signal);
          const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, file.size - source.offset));
          const { bytesRead } = await source.handle.read(
            chunk,
            0,
            chunk.byteLength,
            source.offset,
          );
          throwIfAborted(streamAbort.signal);
          if (bytesRead <= 0) {
            throw new Error(`Ready render ${file.archiveName} was truncated during download.`);
          }
          source.offset += bytesRead;
          if (source.offset === file.size) {
            const completed = await source.handle.stat({ bigint: true });
            if (!completed.isFile() || !sameLocalFileIdentity(file.source, completed)) {
              throw new Error(`Ready render ${file.archiveName} changed during download.`);
            }
            await closeCurrentSource();
            throwIfAborted(streamAbort.signal);
            phase = "padding";
          }
          controller.enqueue(chunk.subarray(0, bytesRead));
          return;
        }

        const padding = tarPadding(file.size);
        fileIndex += 1;
        phase = "header";
        if (padding) {
          controller.enqueue(padding);
          return;
        }
      }
    } catch (error) {
      let streamError = error;
      try {
        await closeCurrentSource();
      } catch (closeError) {
        streamError = new AggregateError(
          [streamError, closeError],
          "Render download failed and its current file handle could not be closed.",
        );
      } finally {
        phase = "done";
        signal.removeEventListener("abort", abortFromRequest);
      }
      if (!consumerCancelled) controller.error(streamError);
    }
  };

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const operation = pullOne(controller);
      activePull = operation;
      void operation.then(() => {
        if (activePull === operation) activePull = undefined;
      }, () => {
        if (activePull === operation) activePull = undefined;
      });
      return operation;
    },
    async cancel(reason) {
      consumerCancelled = true;
      streamAbort.abort(reason);
      signal.removeEventListener("abort", abortFromRequest);
      const closing = closeCurrentSource();
      const results = await Promise.allSettled([
        ...(activePull ? [activePull] : []),
        closing,
      ]);
      const finalClose = await Promise.allSettled([closeCurrentSource()]);
      const failures = [...results, ...finalClose]
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => result.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(failures, "Failed to close the cancelled render download file.");
      }
    },
  }, { highWaterMark: 0 });
}

export async function GET(request: NextRequest, context: RouteContext) {
  const { clientId } = await context.params;
  if (!isExclusiveBatchClientId(clientId)) {
    return NextResponse.json({ ok: false, error: `Unsupported exclusive client: ${clientId}` }, { status: 400 });
  }

  const proxied = await proxyToProductionWorker(
    request,
    `/api/clients/${encodeURIComponent(clientId)}/renders/download`,
  );
  if (proxied) {
    return proxied;
  }

  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  const files = await collectLocalRenderFiles(clientId, request);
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
