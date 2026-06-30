import "server-only";

import { execFile } from "node:child_process";
import { access, open, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { resolveGeneratedPath } from "@/lib/generatedPaths";
import { validateLocalImageFile } from "@/lib/localImageDecode";
import type { BrollMediaType } from "@/lib/types";

export type StudioMediaPreflightItem = {
  lineNumber: number;
  url: string;
  mediaType: BrollMediaType;
  title?: string;
};

export type StudioMediaPreflightIssue = {
  lineNumber: number;
  url: string;
  title?: string;
  severity: "error" | "warning";
  message: string;
};

export type StudioMediaPreflightResult = {
  ok: boolean;
  checked: number;
  issues: StudioMediaPreflightIssue[];
};

type StudioMediaPreflightOptions = {
  validateLocalImage?: (filePath: string) => Promise<boolean | null>;
  probeLocalVideo?: (filePath: string) => Promise<boolean | null>;
};

const PUBLIC_DIR = path.join(process.cwd(), "public");
const SAFE_PUBLIC_SEGMENT = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;
const execFileAsync = promisify(execFile);

function localAssetPath(url: string): string | null {
  if (url.startsWith("/generated/")) {
    const parts = url.slice("/generated/".length).split("/").map(decodeURIComponent).filter(Boolean);
    return resolveGeneratedPath(parts);
  }
  const assetPrefix = url.startsWith("/assets/")
    ? "/assets/"
    : url.startsWith("assets/")
      ? "assets/"
      : null;
  if (!assetPrefix) {
    return null;
  }
  const parts = url.slice(assetPrefix.length).split("/").map(decodeURIComponent).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => !SAFE_PUBLIC_SEGMENT.test(part))) {
    return null;
  }
  const root = path.resolve(PUBLIC_DIR, "assets");
  const filePath = path.resolve(root, ...parts);
  return filePath.startsWith(`${root}${path.sep}`) ? filePath : null;
}

function hasExpectedSignature(bytes: Buffer, mediaType: BrollMediaType, filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (mediaType === "gif") {
    return bytes.subarray(0, 6).toString("ascii") === "GIF87a" ||
      bytes.subarray(0, 6).toString("ascii") === "GIF89a";
  }
  if (mediaType === "video") {
    return lower.endsWith(".mp4") || lower.endsWith(".webm") || lower.endsWith(".mov");
  }
  if (lower.endsWith(".svg")) return false;
  return (
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    bytes.subarray(0, 4).toString("ascii") === "RIFF" ||
    bytes.subarray(0, 6).toString("ascii") === "GIF87a" ||
    bytes.subarray(0, 6).toString("ascii") === "GIF89a"
  );
}

function shouldDecodeProbe(mediaType: BrollMediaType, filePath: string): boolean {
  if (mediaType === "video") {
    return false;
  }
  return /\.(avif|gif|jpe?g|png|webp)$/i.test(filePath);
}

async function probeLocalVideoFile(filePath: string): Promise<boolean | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=codec_type,width,height",
      "-of",
      "default=noprint_wrappers=1",
      filePath,
    ], { timeout: 8000 });
    return /codec_type=video/.test(stdout) && /width=\d+/.test(stdout) && /height=\d+/.test(stdout);
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    return nodeError.code === "ENOENT" ? null : false;
  }
}

async function checkLocal(
  item: StudioMediaPreflightItem,
  filePath: string,
  options: StudioMediaPreflightOptions,
): Promise<StudioMediaPreflightIssue[]> {
  const base = { lineNumber: item.lineNumber, url: item.url, title: item.title };
  try {
    await access(filePath);
    const info = await stat(filePath);
    if (!info.isFile()) {
      return [{ ...base, severity: "error", message: "B-roll asset is not a file." }];
    }
    if (info.size <= 0) {
      return [{ ...base, severity: "error", message: "B-roll asset is empty." }];
    }
    const handle = await open(filePath, "r");
    const header = Buffer.alloc(Math.min(4096, info.size));
    try {
      await handle.read(header, 0, header.length, 0);
    } finally {
      await handle.close();
    }
    if (!hasExpectedSignature(header, item.mediaType, filePath)) {
      return [{ ...base, severity: "error", message: `B-roll asset does not look like a valid ${item.mediaType}.` }];
    }
    if (shouldDecodeProbe(item.mediaType, filePath)) {
      const decodeOk = await (options.validateLocalImage ?? validateLocalImageFile)(filePath);
      if (decodeOk === false) {
        return [{ ...base, severity: "error", message: "B-roll image file cannot be decoded by the local media decoder." }];
      }
    }
    if (item.mediaType === "video" || item.mediaType === "gif") {
      const probeOk = await (options.probeLocalVideo ?? probeLocalVideoFile)(filePath);
      if (probeOk === false) {
        return [{ ...base, severity: "error", message: `B-roll ${item.mediaType} file cannot be decoded by ffprobe.` }];
      }
    }
    return [];
  } catch {
    return [{ ...base, severity: "error", message: "B-roll asset file is missing." }];
  }
}

async function checkRemote(item: StudioMediaPreflightItem): Promise<StudioMediaPreflightIssue[]> {
  const base = { lineNumber: item.lineNumber, url: item.url, title: item.title };
  if (!/^https?:\/\//i.test(item.url)) {
    return [{ ...base, severity: "error", message: "B-roll URL is not a supported local or remote asset." }];
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(item.url, { method: "HEAD", cache: "no-store", signal: controller.signal });
    if (!response.ok) {
      return [{ ...base, severity: "error", message: `Remote B-roll returned HTTP ${response.status}.` }];
    }
    return [];
  } catch {
    return [{ ...base, severity: "error", message: "Remote B-roll could not be reached." }];
  } finally {
    clearTimeout(timeout);
  }
}

export async function preflightStudioMedia(
  items: StudioMediaPreflightItem[],
  options: StudioMediaPreflightOptions = {},
): Promise<StudioMediaPreflightResult> {
  const issues: StudioMediaPreflightIssue[] = [];
  for (const item of items) {
    const filePath = localAssetPath(item.url);
    issues.push(...(filePath ? await checkLocal(item, filePath, options) : await checkRemote(item)));
  }
  return {
    ok: issues.every((issue) => issue.severity !== "error"),
    checked: items.length,
    issues,
  };
}
