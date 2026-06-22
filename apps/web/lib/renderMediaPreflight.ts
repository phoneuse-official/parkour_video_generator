import { execFile } from "node:child_process";
import { access, open, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { resolveGeneratedPath } from "@/lib/generatedPaths";
import type { BrollMediaType, MainCompositionInputProps } from "@/lib/types";

export type RenderMediaPreflightIssue = {
  kind: "audio" | "broll" | "background";
  url: string;
  lineNumber?: number;
  title?: string;
  message: string;
};

export type RenderMediaPreflightResult = {
  ok: boolean;
  checked: number;
  issues: RenderMediaPreflightIssue[];
};

type LocalMediaKind = "audio" | "image" | "gif" | "video";

type LocalMediaRef = {
  kind: RenderMediaPreflightIssue["kind"];
  mediaKind: LocalMediaKind;
  url: string;
  lineNumber?: number;
  title?: string;
};

type RenderMediaPreflightOptions = {
  probeMedia?: (filePath: string, mediaKind: LocalMediaKind) => Promise<boolean | null>;
  probeRemoteMedia?: (url: string, mediaKind: LocalMediaKind) => Promise<boolean>;
  validateLocalImage?: (filePath: string) => Promise<boolean | null>;
};

const PUBLIC_DIR = path.join(process.cwd(), "public");
const SAFE_PUBLIC_SEGMENT = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;
const execFileAsync = promisify(execFile);

function generatedPathFromUrl(url: string): string | null {
  if (!url.startsWith("/generated/")) {
    return null;
  }
  try {
    const parts = url.slice("/generated/".length).split("/").map(decodeURIComponent).filter(Boolean);
    return resolveGeneratedPath(parts);
  } catch {
    return null;
  }
}

function publicAssetPathFromUrl(url: string): string | null {
  const assetPrefix = url.startsWith("/assets/")
    ? "/assets/"
    : url.startsWith("assets/")
      ? "assets/"
      : null;
  if (!assetPrefix) {
    return null;
  }
  try {
    const parts = url.slice(assetPrefix.length).split("/").map(decodeURIComponent).filter(Boolean);
    if (parts.length === 0 || parts.some((part) => !SAFE_PUBLIC_SEGMENT.test(part))) {
      return null;
    }
    const root = path.resolve(PUBLIC_DIR, "assets");
    const filePath = path.resolve(root, ...parts);
    return filePath.startsWith(`${root}${path.sep}`) ? filePath : null;
  } catch {
    return null;
  }
}

function localPathFromUrl(url: string): string | null {
  return generatedPathFromUrl(url) ?? publicAssetPathFromUrl(url);
}

function isRemoteUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function hasExpectedSignature(bytes: Buffer, mediaKind: LocalMediaKind, filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const ascii4 = bytes.subarray(0, 4).toString("ascii");
  const ascii6 = bytes.subarray(0, 6).toString("ascii");

  if (mediaKind === "audio") {
    return (
      ascii4 === "RIFF" ||
      ascii4 === "OggS" ||
      bytes.subarray(0, 3).toString("ascii") === "ID3" ||
      bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xfb])) ||
      bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xf3])) ||
      bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xf2])) ||
      bytes.subarray(4, 8).toString("ascii") === "ftyp"
    );
  }

  if (mediaKind === "video") {
    return (
      lower.endsWith(".mp4") && bytes.subarray(4, 8).toString("ascii") === "ftyp" ||
      lower.endsWith(".mov") && bytes.subarray(4, 8).toString("ascii") === "ftyp" ||
      lower.endsWith(".webm") && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    );
  }

  if (mediaKind === "gif") {
    return ascii6 === "GIF87a" || ascii6 === "GIF89a";
  }

  if (lower.endsWith(".svg")) {
    return bytes.toString("utf8", 0, Math.min(bytes.length, 256)).includes("<svg");
  }

  return (
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    ascii4 === "RIFF" ||
    ascii6 === "GIF87a" ||
    ascii6 === "GIF89a"
  );
}

async function defaultProbeMedia(filePath: string, mediaKind: LocalMediaKind): Promise<boolean | null> {
  if (mediaKind !== "audio" && mediaKind !== "video") {
    return null;
  }
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ], { timeout: 7000 });
    const duration = Number(stdout.trim());
    return Number.isFinite(duration) && duration > 0;
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    return nodeError.code === "ENOENT" ? null : false;
  }
}

async function defaultValidateLocalImage(filePath: string): Promise<boolean | null> {
  try {
    const { stdout } = await execFileAsync("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", filePath], {
      timeout: 5000,
    });
    const width = /pixelWidth:\s*(\d+)/.exec(stdout)?.[1];
    const height = /pixelHeight:\s*(\d+)/.exec(stdout)?.[1];
    return Boolean(width && height && Number(width) > 0 && Number(height) > 0);
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    return nodeError.code === "ENOENT" ? null : false;
  }
}

async function defaultProbeRemoteMedia(url: string, mediaKind: LocalMediaKind): Promise<boolean> {
  if (mediaKind !== "video") {
    return false;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, {
      method: "HEAD",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      return false;
    }
    const contentLength = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(contentLength) && contentLength <= 0) {
      return false;
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    return !contentType ||
      contentType.startsWith("video/") ||
      contentType === "application/octet-stream" ||
      contentType === "binary/octet-stream";
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function brollMediaKind(mediaType: BrollMediaType): LocalMediaKind {
  if (mediaType === "video") return "video";
  if (mediaType === "gif") return "gif";
  return "image";
}

function collectRefs(props: MainCompositionInputProps): LocalMediaRef[] {
  const refs: LocalMediaRef[] = [];
  for (const segment of props.segments) {
    refs.push({
      kind: "audio",
      mediaKind: "audio",
      url: segment.audioUrl,
      lineNumber: segment.lineNumber,
    });
    for (const broll of segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : []) {
      if (broll.url.startsWith("card://")) {
        continue;
      }
      refs.push({
        kind: "broll",
        mediaKind: brollMediaKind(broll.mediaType),
        url: broll.url,
        lineNumber: segment.lineNumber,
        title: broll.title,
      });
    }
  }

  if (props.background?.path) {
    refs.push({ kind: "background", mediaKind: "video", url: props.background.path });
  } else {
    refs.push({ kind: "background", mediaKind: "video", url: "" });
  }
  for (const clip of props.background?.clips ?? []) {
    refs.push({ kind: "background", mediaKind: "video", url: clip.path });
  }

  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.kind}:${ref.lineNumber ?? ""}:${ref.url}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

async function checkRef(
  ref: LocalMediaRef,
  options: RenderMediaPreflightOptions,
): Promise<RenderMediaPreflightIssue[]> {
  const base = { kind: ref.kind, url: ref.url, lineNumber: ref.lineNumber, title: ref.title };
  if (!ref.url) {
    return [{ ...base, message: "Render background is missing; regenerate this variant before rendering." }];
  }
  const filePath = localPathFromUrl(ref.url);
  if (!filePath) {
    if (ref.kind === "background" && ref.mediaKind === "video" && isRemoteUrl(ref.url)) {
      const remoteOk = await (options.probeRemoteMedia ?? defaultProbeRemoteMedia)(ref.url, ref.mediaKind);
      return remoteOk
        ? []
        : [{ ...base, message: "Remote background video could not be reached or does not look like video media." }];
    }
    return [{
      ...base,
      message: `${ref.kind} URL is not a supported local render asset.`,
    }];
  }

  try {
    await access(filePath);
    const info = await stat(filePath);
    if (!info.isFile()) {
      return [{ ...base, message: `${ref.kind} asset is not a file.` }];
    }
    if (info.size <= 0) {
      return [{ ...base, message: `${ref.kind} asset is empty.` }];
    }
    const handle = await open(filePath, "r");
    const header = Buffer.alloc(Math.min(4096, info.size));
    try {
      await handle.read(header, 0, header.length, 0);
    } finally {
      await handle.close();
    }
    if (!hasExpectedSignature(header, ref.mediaKind, filePath)) {
      return [{ ...base, message: `${ref.kind} asset does not look like a valid ${ref.mediaKind}.` }];
    }
    if (ref.mediaKind === "audio" || ref.mediaKind === "video") {
      const probeOk = await (options.probeMedia ?? defaultProbeMedia)(filePath, ref.mediaKind);
      if (probeOk === false) {
        return [{ ...base, message: `${ref.kind} asset cannot be decoded or has no seekable duration.` }];
      }
    } else if (ref.mediaKind === "image" || ref.mediaKind === "gif") {
      const imageOk = await (options.validateLocalImage ?? defaultValidateLocalImage)(filePath);
      if (imageOk === false) {
        return [{ ...base, message: `${ref.kind} image cannot be decoded by the local media decoder.` }];
      }
    }
    return [];
  } catch {
    return [{ ...base, message: `${ref.kind} asset file is missing.` }];
  }
}

export async function preflightRenderMedia(
  props: MainCompositionInputProps,
  options: RenderMediaPreflightOptions = {},
): Promise<RenderMediaPreflightResult> {
  const refs = collectRefs(props);
  const issues: RenderMediaPreflightIssue[] = [];
  for (const ref of refs) {
    issues.push(...(await checkRef(ref, options)));
  }
  return {
    ok: issues.length === 0,
    checked: refs.length,
    issues,
  };
}
