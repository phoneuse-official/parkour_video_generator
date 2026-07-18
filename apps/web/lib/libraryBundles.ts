import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";
import { syncRemixArtifactsFromWorker } from "@/lib/remixArtifactSync";
import { getRenderArtifact } from "@/lib/renderArtifactStore";

export type LibraryBundleFile = {
  id: string;
  artifactId: string;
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
// 6h: a 20GB transfer on slow links plus browser resume-after-break
// needs a wider window than the old 1h.
const BUNDLE_TTL_MS = 6 * 60 * 60 * 1000;
// The largest historical client group currently contains 291 videos. Keep a
// hard ceiling, but size it so the Library's server-resolved "download group"
// action remains usable instead of presenting a button that always fails.
const MAX_BUNDLE_FILES = 500;
const TAR_NAME_MAX_BYTES = 100;
const BUNDLE_MANIFEST_NAME = /^[a-f0-9-]{36}\.json$/i;

function safeName(value: string, fallback: string): string {
  const sanitize = (input: string) => input
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 72);
  return sanitize(value) || sanitize(fallback) || "item";
}

function stableArchiveName(
  directory: string,
  title: string,
  fallback: string,
  stableKey: string,
): string {
  const safeDirectory = directory
    .split("/")
    .filter(Boolean)
    .map((segment) => safeName(segment, "videos").slice(0, 24))
    .join("/");
  const digest = createHash("sha256").update(stableKey).digest("hex").slice(0, 16);
  const suffix = `--${digest}.mp4`;
  const prefix = safeDirectory ? `${safeDirectory}/` : "";
  const available = TAR_NAME_MAX_BYTES - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  if (available < 1) throw new Error("Bundle archive directory is too long.");
  const base = safeName(title, fallback).slice(0, available) || safeName(fallback, "video").slice(0, available);
  return `${prefix}${base}${suffix}`;
}

function assertUniqueArchiveNames(files: LibraryBundleFile[]): void {
  const names = new Set<string>();
  for (const file of files) {
    if (Buffer.byteLength(file.archiveName) > TAR_NAME_MAX_BYTES) {
      throw new Error(`Bundle archive path exceeds ${TAR_NAME_MAX_BYTES} bytes: ${file.archiveName}`);
    }
    if (names.has(file.archiveName)) {
      throw new Error(`Bundle archive filename collision: ${file.archiveName}`);
    }
    names.add(file.archiveName);
  }
}

export async function cleanupExpiredLibraryBundles(now = Date.now()): Promise<number> {
  const entries = await readdir(BUNDLE_DIR, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  await Promise.all(entries.map(async (entry) => {
    if (!entry.isFile() || !BUNDLE_MANIFEST_NAME.test(entry.name)) return;
    const manifestPath = path.join(BUNDLE_DIR, entry.name);
    let expired = true;
    try {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { expiresAt?: unknown };
      const expiresAt = typeof manifest.expiresAt === "string" ? Date.parse(manifest.expiresAt) : Number.NaN;
      expired = !Number.isFinite(expiresAt) || expiresAt <= now;
    } catch {
      expired = true;
    }
    if (!expired) return;
    try {
      await unlink(manifestPath);
      removed += 1;
    } catch {
      // A concurrent request may already have removed it.
    }
  }));
  return removed;
}

export async function createLibraryBundle(
  ids: string[],
  label = "parkourforge-videos",
  options: {
    postingAssignments?: Record<string, LibraryBundleFile["posting"]>;
    postingEntries?: Array<{ artifactId: string; posting: NonNullable<LibraryBundleFile["posting"]> }>;
    // Whole-group downloads resolve their IDs server-side from the artifact
    // store, so the set can legitimately contain stale rows whose file was
    // already reclaimed (e.g. the disk autocleaner removed a completed render
    // but its DB row lingers). For those, package everything that still exists
    // instead of failing the entire archive on the first missing member. Kept
    // OFF for hand-picked `ids` selections and posting packages, where a
    // missing selected file should surface (see the strict test contract).
    tolerateMissing?: boolean;
  } = {},
): Promise<LibraryBundleManifest> {
  const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  const postingRequests = new Map(
    (options.postingEntries ?? []).map((entry) => {
      const manifestId = `${entry.artifactId}:${entry.posting.taskId}`;
      return [manifestId, { lookupId: entry.artifactId, manifestId, posting: entry.posting }] as const;
    }),
  );
  const requests = postingRequests.size > 0
    ? Array.from(postingRequests.values())
    : uniqueIds.map((id) => ({ lookupId: id, manifestId: id, posting: options.postingAssignments?.[id] }));
  if (requests.length > MAX_BUNDLE_FILES) {
    throw new Error(`A bundle can contain at most ${MAX_BUNDLE_FILES} videos; received ${requests.length}.`);
  }
  const hasMissingRemix = requests.some((item) =>
    item.lookupId.startsWith("remix:") && !getRenderArtifact(item.lookupId));
  if (hasMissingRemix) await syncRemixArtifactsFromWorker();
  const files: LibraryBundleFile[] = [];
  const archiveNames = new Set<string>();
  for (const request of requests) {
    const id = request.lookupId;
    const artifact = getRenderArtifact(id);
    if (!artifact || artifact.qaStatus === "superseded") continue;
    if (request.posting && !artifact.readyToPost) continue;
    const info = await stat(artifact.filePath).catch(() => null);
    if (!info?.isFile()) continue;
    const posting = request.posting;
    const archiveDirectory = posting
      ? `posting/${safeName(posting.platform, "platform").slice(0, 16)}/${safeName(posting.accountHandle, "account").slice(0, 24)}`
      : artifact.pipeline;
    const archiveName = stableArchiveName(
      archiveDirectory,
      artifact.title,
      artifact.variantId,
      request.manifestId,
    );
    if (archiveNames.has(archiveName)) throw new Error(`Bundle archive filename collision: ${archiveName}`);
    archiveNames.add(archiveName);
    files.push({
      id: request.manifestId,
      artifactId: artifact.id,
      path: artifact.filePath,
      archiveName,
      sizeBytes: info.size,
      pipeline: artifact.pipeline,
      title: artifact.title,
      qaStatus: artifact.qaStatus,
      gateScore: artifact.gateScore,
      readyToPost: artifact.readyToPost,
      posting,
    });
  }
  if (!options.tolerateMissing && files.length !== requests.length) {
    const packagedIds = new Set(files.map((file) => file.id));
    const missingIds = requests
      .filter((request) => !packagedIds.has(request.manifestId))
      .map((request) => request.lookupId);
    throw new Error(`Bundle is incomplete; unavailable or ineligible videos: ${missingIds.join(", ")}`);
  }
  if (files.length === 0) throw new Error("No downloadable final videos were selected.");
  assertUniqueArchiveNames(files);
  const id = crypto.randomUUID();
  const manifest: LibraryBundleManifest = {
    id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + BUNDLE_TTL_MS).toISOString(),
    label: safeName(label, "parkourforge-videos"),
    files,
  };
  await mkdir(BUNDLE_DIR, { recursive: true });
  await cleanupExpiredLibraryBundles();
  await writeFile(path.join(BUNDLE_DIR, `${id}.json`), JSON.stringify(manifest, null, 2), { encoding: "utf8", mode: 0o600 });
  return manifest;
}

export async function readLibraryBundle(id: string): Promise<LibraryBundleManifest | null> {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  const manifestPath = path.join(BUNDLE_DIR, `${id}.json`);
  try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as LibraryBundleManifest;
    if (Date.parse(manifest.expiresAt) > Date.now()) return manifest;
    await unlink(manifestPath).catch(() => undefined);
    return null;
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

async function* fileChunks(filePath: string): AsyncGenerator<Uint8Array> {
  const stream = createReadStream(filePath);
  try {
    for await (const chunk of stream) yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  } finally {
    stream.destroy();
  }
}

type TarSegment =
  | { kind: "buffer"; length: number; buffer: () => Buffer }
  | { kind: "file"; length: number; path: string };

function bundleSegments(manifest: LibraryBundleManifest, manifestCsv: Buffer): TarSegment[] {
  const segments: TarSegment[] = [
    { kind: "buffer", length: 512, buffer: () => Buffer.from(tarHeader("manifest.csv", manifestCsv.length)) },
    { kind: "buffer", length: manifestCsv.length, buffer: () => manifestCsv },
  ];
  const csvPadding = padding(manifestCsv.length);
  if (csvPadding) {
    segments.push({ kind: "buffer", length: csvPadding.length, buffer: () => Buffer.alloc(csvPadding.length, 0) });
  }
  for (const file of manifest.files) {
    segments.push({ kind: "buffer", length: 512, buffer: () => Buffer.from(tarHeader(file.archiveName, file.sizeBytes)) });
    segments.push({ kind: "file", length: file.sizeBytes, path: file.path });
    const filePadding = padding(file.sizeBytes);
    if (filePadding) {
      segments.push({ kind: "buffer", length: filePadding.length, buffer: () => Buffer.alloc(filePadding.length, 0) });
    }
  }
  segments.push({ kind: "buffer", length: 1024, buffer: () => Buffer.alloc(1024) });
  return segments;
}

export function libraryBundleTar(
  manifest: LibraryBundleManifest,
  range?: { start: number; end: number },
): { stream: ReadableStream<Uint8Array>; size: number } {
  assertUniqueArchiveNames(manifest.files);
  const manifestCsv = csv(manifest);
  const size = 512 + manifestCsv.length + (padding(manifestCsv.length)?.length ?? 0) +
    manifest.files.reduce((sum, file) => sum + 512 + file.sizeBytes + (padding(file.sizeBytes)?.length ?? 0), 0) + 1024;

  // The tar layout is deterministic (the manifest pins names and sizes), so
  // any byte range can be served by walking the segment table and seeking
  // directly into member files — download managers can then RESUME an
  // interrupted 20GB transfer instead of restarting from byte zero.
  const rangeStart = range ? range.start : 0;
  const rangeEnd = range ? range.end : size - 1;

  async function* chunks(): AsyncGenerator<Uint8Array> {
    let offset = 0;
    for (const segment of bundleSegments(manifest, manifestCsv)) {
      const segmentStart = offset;
      const segmentEnd = offset + segment.length;
      offset = segmentEnd;
      if (segmentEnd <= rangeStart) continue;
      if (segmentStart > rangeEnd) break;
      const from = Math.max(0, rangeStart - segmentStart);
      const to = Math.min(segment.length, rangeEnd + 1 - segmentStart);
      if (segment.kind === "buffer") {
        const buffer = segment.buffer();
        yield from === 0 && to === buffer.length ? buffer : buffer.subarray(from, to);
        continue;
      }
      const stream = createReadStream(segment.path, { start: from, end: to - 1 });
      try {
        for await (const chunk of stream) {
          yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        }
      } finally {
        stream.destroy();
      }
    }
  }

  const iterator = chunks();
  let settled = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (settled) return;
      try {
        const chunk = await iterator.next();
        if (settled) return;
        if (chunk.done) {
          settled = true;
          controller.close();
        } else {
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        if (settled) return;
        settled = true;
        controller.error(error);
      }
    },
    async cancel() {
      settled = true;
      await iterator.return(undefined);
    },
  });
  return { stream, size };
}
