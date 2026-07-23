import "server-only";

import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveBrandLibraryClipAuthority } from "@/lib/dapitalBrollLibrary";
import { generatedSegmentAudioFileName } from "@/lib/generatedAudio";
import { generatedAssetUrl, resolveGeneratedPath } from "@/lib/generatedPaths";
import { prepareTtsText } from "@/lib/ttsText";
import type { FrameBroll, MainCompositionInputProps } from "@/lib/types";
import { getCompanyScopedVariantId } from "@/lib/variant";

export const EXCLUSIVE_MEDIA_INTEGRITY_VERSION = "exclusive-media-integrity-v1" as const;

export type ExclusiveMediaDigest = {
  kind: "final-video" | "narration" | "broll" | "background" | "music" | "sfx" | "inline";
  url: string;
  lineNumber?: number;
  sha256: string;
  sizeBytes: number;
  libraryClipId?: string;
  sourceManifestSha256?: string;
};

export type ExclusiveMediaIntegrityAudit = {
  version: typeof EXCLUSIVE_MEDIA_INTEGRITY_VERSION;
  companyId: string;
  variantId: string;
  propsSha256: string;
  contractDigest: string;
  valid: boolean;
  issues: string[];
  finalVideo: ExclusiveMediaDigest;
  narration: ExclusiveMediaDigest[];
  broll: ExclusiveMediaDigest[];
  supportingMedia: ExclusiveMediaDigest[];
};

const PUBLIC_ASSETS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public/assets",
);
const SAFE_PUBLIC_SEGMENT = /^[a-zA-Z0-9_][a-zA-Z0-9._\-[\]()]*$/;

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}

export function stableJsonSha256(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(stableValue(value)))
    .digest("hex");
}

export async function sha256MediaFile(filePath: string): Promise<{
  sha256: string;
  sizeBytes: number;
}> {
  const fileStat = await lstat(filePath);
  if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size <= 0) {
    throw new Error(`Media integrity target is not a non-empty regular file: ${filePath}`);
  }
  const sha256 = await new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
  return { sha256, sizeBytes: fileStat.size };
}

function generatedPathFromUrl(url: string): string | null {
  if (!url.startsWith("/generated/")) return null;
  try {
    return resolveGeneratedPath(
      url.slice("/generated/".length).split("/").map(decodeURIComponent).filter(Boolean),
    );
  } catch {
    return null;
  }
}

function publicAssetPathFromUrl(url: string): string | null {
  const prefix = url.startsWith("/assets/") ? "/assets/" : url.startsWith("assets/") ? "assets/" : null;
  if (!prefix) return null;
  try {
    const parts = url.slice(prefix.length).split("/").map(decodeURIComponent).filter(Boolean);
    if (parts.length === 0 || parts.some((part) => !SAFE_PUBLIC_SEGMENT.test(part))) return null;
    const filePath = path.resolve(PUBLIC_ASSETS_DIR, ...parts);
    return filePath.startsWith(`${PUBLIC_ASSETS_DIR}${path.sep}`) ? filePath : null;
  } catch {
    return null;
  }
}

function localMediaPath(url: string): string | null {
  if (/^file:\/\//i.test(url)) {
    try {
      return new URL(url).pathname;
    } catch {
      return null;
    }
  }
  if (/^\/(?:Users|Volumes|private|tmp|var|opt|data)\//.test(url)) return url;
  return generatedPathFromUrl(url) ?? publicAssetPathFromUrl(url);
}

function segmentBrolls(
  segment: MainCompositionInputProps["segments"][number],
): FrameBroll[] {
  if (segment.brolls?.length) return segment.brolls;
  return segment.broll ? [segment.broll] : [];
}

async function digestUrl(
  kind: ExclusiveMediaDigest["kind"],
  url: string,
  lineNumber?: number,
): Promise<ExclusiveMediaDigest> {
  if (kind === "inline") {
    return {
      kind,
      url,
      lineNumber,
      sha256: createHash("sha256").update(url).digest("hex"),
      sizeBytes: Buffer.byteLength(url),
    };
  }
  const filePath = localMediaPath(url);
  if (!filePath) {
    throw new Error(`${kind} URL is not an immutable local asset: ${url}`);
  }
  return { kind, url, lineNumber, ...(await sha256MediaFile(filePath)) };
}

async function digestBroll(
  companyId: string,
  lineNumber: number,
  broll: FrameBroll,
): Promise<ExclusiveMediaDigest> {
  if (broll.url.startsWith("card://")) {
    return digestUrl("inline", broll.url, lineNumber);
  }
  const digest = await digestUrl("broll", broll.url, lineNumber);
  const clipId = broll.libraryClipId?.trim();
  if (clipId) {
    const authority = await resolveBrandLibraryClipAuthority(companyId, clipId);
    if (!authority) {
      throw new Error(`Library clip ${clipId} has no server authority.`);
    }
    if (digest.sha256 !== authority.contentSha256) {
      throw new Error(`Library clip ${clipId} URL bytes do not match its manifest source.`);
    }
    return {
      ...digest,
      libraryClipId: clipId,
      sourceManifestSha256: authority.sourceManifestSha256,
    };
  }
  if (broll.source === "generated") {
    const generatedPrefix = `/generated/broll/${encodeURIComponent(companyId)}-`;
    if (!broll.url.startsWith(generatedPrefix)) {
      throw new Error(
        `Generated ${companyId} B-roll points outside its company-scoped generated namespace: ${broll.url}`,
      );
    }
    return digest;
  }
  throw new Error(`Non-generated B-roll ${broll.url} has no authoritative library clip id.`);
}

function sameDigest(left: ExclusiveMediaDigest, right: ExclusiveMediaDigest): boolean {
  return left.kind === right.kind &&
    left.url === right.url &&
    left.lineNumber === right.lineNumber &&
    left.sha256 === right.sha256 &&
    left.sizeBytes === right.sizeBytes &&
    left.libraryClipId === right.libraryClipId &&
    left.sourceManifestSha256 === right.sourceManifestSha256;
}

export async function buildExclusiveMediaIntegrityAudit(params: {
  finalPath: string;
  props: MainCompositionInputProps;
  variantId: string;
  contractDigest: string;
}): Promise<ExclusiveMediaIntegrityAudit> {
  const { finalPath, props, variantId, contractDigest } = params;
  const issues: string[] = [];
  const narration: ExclusiveMediaDigest[] = [];
  const broll: ExclusiveMediaDigest[] = [];
  const supportingMedia: ExclusiveMediaDigest[] = [];
  let finalVideo: ExclusiveMediaDigest;
  try {
    finalVideo = {
      kind: "final-video",
      url: finalPath,
      ...(await sha256MediaFile(finalPath)),
    };
  } catch (error) {
    finalVideo = { kind: "final-video", url: finalPath, sha256: "", sizeBytes: 0 };
    issues.push(error instanceof Error ? error.message : String(error));
  }
  const scopedVariantId = getCompanyScopedVariantId(
    props.companyId,
    props.audioSourceVariantId ?? variantId,
  );
  for (const [segmentIndex, segment] of props.segments.entries()) {
    try {
      const preparedText = prepareTtsText(segment.text);
      const expectedAudioName = generatedSegmentAudioFileName({
        scopedVariantId,
        segmentIndex,
        speaker: segment.speaker,
        spokenText: preparedText.spokenText,
        voiceVariation: props.visualStyle?.voiceVariation,
      });
      const expectedAudioUrl = generatedAssetUrl("audio", expectedAudioName);
      if (segment.audioUrl !== expectedAudioUrl) {
        throw new Error(
          `narration URL is not bound to the rendered speaker/text identity (expected ${expectedAudioUrl})`,
        );
      }
      narration.push(await digestUrl("narration", segment.audioUrl, segment.lineNumber));
    } catch (error) {
      issues.push(`Line ${segment.lineNumber}: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const asset of segmentBrolls(segment)) {
      try {
        broll.push(await digestBroll(props.companyId, segment.lineNumber, asset));
      } catch (error) {
        issues.push(`Line ${segment.lineNumber}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  for (const asset of props.spanningBrolls ?? []) {
    try {
      broll.push(await digestBroll(props.companyId, 0, asset));
    } catch (error) {
      issues.push(`Spanning B-roll: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const support = [
    ...(props.background?.path
      ? [{ kind: "background" as const, url: props.background.path }]
      : []),
    ...(props.background?.clips ?? []).map((clip) => ({ kind: "background" as const, url: clip.path })),
    ...(props.musicBed?.enabled && props.musicBed.assetPath
      ? [{ kind: "music" as const, url: props.musicBed.assetPath }]
      : []),
    ...(props.sfxEvents ?? [])
      .filter((event) => Boolean(event.assetPath))
      .map((event) => ({ kind: "sfx" as const, url: event.assetPath! })),
  ];
  for (const item of support) {
    try {
      supportingMedia.push(await digestUrl(item.kind, item.url));
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }
  }
  return {
    version: EXCLUSIVE_MEDIA_INTEGRITY_VERSION,
    companyId: props.companyId,
    variantId,
    propsSha256: stableJsonSha256(props),
    contractDigest,
    valid: issues.length === 0,
    issues: [...new Set(issues)],
    finalVideo,
    narration,
    broll,
    supportingMedia,
  };
}

export async function verifyExclusiveMediaIntegrityAudit(params: {
  expected: ExclusiveMediaIntegrityAudit | undefined;
  finalPath: string;
  props: MainCompositionInputProps;
  variantId: string;
  contractDigest: string;
}): Promise<boolean> {
  const expected = params.expected;
  if (
    !expected ||
    expected.version !== EXCLUSIVE_MEDIA_INTEGRITY_VERSION ||
    expected.companyId !== params.props.companyId ||
    expected.variantId !== params.variantId ||
    expected.contractDigest !== params.contractDigest ||
    !expected.valid
  ) {
    return false;
  }
  const actual = await buildExclusiveMediaIntegrityAudit(params);
  return actual.valid &&
    actual.propsSha256 === expected.propsSha256 &&
    sameDigest(actual.finalVideo, expected.finalVideo) &&
    actual.narration.length === expected.narration.length &&
    actual.narration.every((digest, index) => sameDigest(digest, expected.narration[index])) &&
    actual.broll.length === expected.broll.length &&
    actual.broll.every((digest, index) => sameDigest(digest, expected.broll[index])) &&
    actual.supportingMedia.length === expected.supportingMedia.length &&
    actual.supportingMedia.every((digest, index) => sameDigest(digest, expected.supportingMedia[index]));
}
