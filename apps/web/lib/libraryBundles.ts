import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";
import { getRenderArtifact } from "@/lib/renderArtifactStore";
import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
} from "@/lib/workerProxyAccess";

export type LibraryBundleFile = {
  id: string;
  path: string;
  archiveName: string;
  sizeBytes: number;
  pipeline: string;
  title: string;
  qaStatus?: string;
  gateScore?: number;
  readyToPost: boolean;
  posting?: {
    taskId: string;
    platform: string;
    accountHandle: string;
    deviceLabel: string;
    caption: string;
  };
};

export type LibraryBundleManifest = {
  id: string;
  createdAt: string;
  expiresAt: string;
  label: string;
  files: LibraryBundleFile[];
};

const BUNDLE_DIR = path.join(GENERATED_HISTORY_DIR, "library-bundles");
const VIDEO_WORKER_BASE = (
  process.env.VIDEO_WORKER_BASE || process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://127.0.0.1:8789"
).replace(/\/+$/, "");

function safeName(value: string, fallback: string): string {
  return value
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 72) || fallback;
}

async function workerJobs(): Promise<Array<Record<string, unknown>>> {
  const headers = new Headers({ [WORKER_PROXY_HEADER]: WORKER_PROXY_HEADER_VALUE });
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) headers.set(WORKER_PROXY_TOKEN_HEADER, token);
  try {
    const response = await fetch(`${VIDEO_WORKER_BASE}/api/bootstrap`, {
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return [];
    const payload = await response.json() as { jobs?: Array<Record<string, unknown>> };
    return Array.isArray(payload.jobs) ? payload.jobs : [];
  } catch {
    return [];
  }
}

export async function createLibraryBundle(
  ids: string[],
  label = "parkourforge-videos",
  options: {
    postingAssignments?: Record<string, LibraryBundleFile["posting"]>;
    postingEntries?: Array<{ artifactId: string; posting: NonNullable<LibraryBundleFile["posting"]> }>;
  } = {},
): Promise<LibraryBundleManifest> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean))).slice(0, 200);
  const requests = options.postingEntries?.length
    ? options.postingEntries.slice(0, 200).map((entry) => ({
        lookupId: entry.artifactId,
        manifestId: `${entry.artifactId}:${entry.posting.taskId}`,
        posting: entry.posting,
      }))
    : uniqueIds.map((id) => ({ lookupId: id, manifestId: id, posting: options.postingAssignments?.[id] }));
  const remixIds = new Set(requests.filter((item) => item.lookupId.startsWith("remix:")).map((item) => item.lookupId.slice(6)));
  const remixJobs = remixIds.size > 0 ? await workerJobs() : [];
  const remixById = new Map(remixJobs.flatMap((job) => typeof job.id === "string" ? [[job.id, job] as const] : []));
  const files: LibraryBundleFile[] = [];
  for (const request of requests) {
    const id = request.lookupId;
    if (id.startsWith("remix:")) {
      const jobId = id.slice(6);
      const job = remixById.get(jobId);
      const filePath = typeof job?.finalPath === "string"
        ? job.finalPath
        : typeof job?.final_path === "string"
          ? job.final_path
          : "";
      if (!filePath) continue;
      const info = await stat(filePath).catch(() => null);
      if (!info?.isFile()) continue;
      const title = typeof job?.title === "string" ? job.title : jobId;
      files.push({
        id: request.manifestId,
        path: filePath,
        archiveName: `remix/${safeName(title, jobId)}.mp4`,
        sizeBytes: info.size,
        pipeline: "remix",
        title,
        readyToPost: true,
        posting: request.posting,
      });
      continue;
    }
    const artifact = getRenderArtifact(id);
    if (!artifact || artifact.qaStatus === "superseded") continue;
    if (request.posting && !artifact.readyToPost) continue;
    const info = await stat(artifact.filePath).catch(() => null);
    if (!info?.isFile()) continue;
    const posting = request.posting;
    files.push({
      id: request.manifestId,
      path: artifact.filePath,
      archiveName: posting
        ? `posting/${safeName(posting.platform, "platform")}/${safeName(posting.accountHandle, "account")}/${safeName(artifact.title, artifact.variantId)}.mp4`
        : `${artifact.pipeline}/${safeName(artifact.title, artifact.variantId)}.mp4`,
      sizeBytes: info.size,
      pipeline: artifact.pipeline,
      title: artifact.title,
      qaStatus: artifact.qaStatus,
      gateScore: artifact.gateScore,
      readyToPost: artifact.readyToPost,
      posting,
    });
  }
  if (files.length === 0) throw new Error("No downloadable final videos were selected.");
  const id = crypto.randomUUID();
  const manifest: LibraryBundleManifest = {
    id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    label: safeName(label, "parkourforge-videos"),
    files,
  };
  await mkdir(BUNDLE_DIR, { recursive: true });
  await writeFile(path.join(BUNDLE_DIR, `${id}.json`), JSON.stringify(manifest, null, 2), { encoding: "utf8", mode: 0o600 });
  return manifest;
}

export async function readLibraryBundle(id: string): Promise<LibraryBundleManifest | null> {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  try {
    const manifest = JSON.parse(await readFile(path.join(BUNDLE_DIR, `${id}.json`), "utf8")) as LibraryBundleManifest;
    return Date.parse(manifest.expiresAt) > Date.now() ? manifest : null;
  } catch {
    return null;
  }
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, "0").slice(-(length - 1)) + "\0";
}

function tarHeader(nameRaw: string, size: number, mtime = new Date()): Uint8Array {
  const header = Buffer.alloc(512, 0);
  const name = nameRaw.replace(/[^\x20-\x7E]/g, "").slice(0, 100);
  header.write(name, 0, Math.min(Buffer.byteLength(name), 100), "utf8");
  header.write(octal(0o644, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(size, 12), 124, 12, "ascii");
  header.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function padding(size: number): Uint8Array | null {
  const remainder = size % 512;
  return remainder === 0 ? null : Buffer.alloc(512 - remainder, 0);
}

function csv(manifest: LibraryBundleManifest): Buffer {
  const quote = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const rows = [
    ["id", "pipeline", "title", "qaStatus", "gateScore", "readyToPost", "platform", "accountHandle", "deviceLabel", "caption", "taskId", "file"],
    ...manifest.files.map((file) => [
      file.id, file.pipeline, file.title, file.qaStatus, file.gateScore, file.readyToPost,
      file.posting?.platform, file.posting?.accountHandle, file.posting?.deviceLabel,
      file.posting?.caption, file.posting?.taskId, file.archiveName,
    ]),
  ];
  return Buffer.from(rows.map((row) => row.map(quote).join(",")).join("\n") + "\n", "utf8");
}

async function pipeFile(filePath: string, controller: ReadableStreamDefaultController<Uint8Array>) {
  const stream = createReadStream(filePath);
  for await (const chunk of stream) controller.enqueue(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
}

export function libraryBundleTar(manifest: LibraryBundleManifest): { stream: ReadableStream<Uint8Array>; size: number } {
  const manifestCsv = csv(manifest);
  const size = 512 + manifestCsv.length + (padding(manifestCsv.length)?.length ?? 0) +
    manifest.files.reduce((sum, file) => sum + 512 + file.sizeBytes + (padding(file.sizeBytes)?.length ?? 0), 0) + 1024;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(tarHeader("manifest.csv", manifestCsv.length));
        controller.enqueue(manifestCsv);
        const csvPadding = padding(manifestCsv.length);
        if (csvPadding) controller.enqueue(csvPadding);
        for (const file of manifest.files) {
          controller.enqueue(tarHeader(file.archiveName, file.sizeBytes));
          await pipeFile(file.path, controller);
          const filePadding = padding(file.sizeBytes);
          if (filePadding) controller.enqueue(filePadding);
        }
        controller.enqueue(Buffer.alloc(1024));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return { stream, size };
}
