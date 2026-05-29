import "server-only";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { CompanyId } from "@/config/brand";
import {
  getGeneratedRenderPostTextPath,
  type RenderOutputScope,
} from "@/lib/generatedPaths";

const FALLBACK_KEYWORD = "VIDEO";
const RESERVED_KEYWORDS = new Set([
  "A",
  "AN",
  "AND",
  "ARE",
  "FOR",
  "FROM",
  "IN",
  "IT",
  "OF",
  "ON",
  "OR",
  "THE",
  "THIS",
  "TO",
  "WITH",
  "YOU",
  "YOUR",
]);

export type RenderPostTextInfo = {
  title?: string;
  keyword?: string;
  caption?: string;
  dmTemplate?: string;
  sourceUrl?: string;
  renderedAt?: string;
  videoFilename?: string;
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatRenderDateStamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function normalizeRenderKeyword(value: string | undefined | null): string | null {
  if (!value) return null;
  const normalized = value
    .trim()
    .replace(/^#/, "")
    .replace(/[^a-z0-9]+/gi, "")
    .toUpperCase();
  if (normalized.length < 2) return null;
  const keyword = normalized.slice(0, 24);
  if (RESERVED_KEYWORDS.has(keyword)) return null;
  return keyword;
}

export function extractRenderKeyword(value: string | undefined | null): string | null {
  if (!value) return null;
  const patterns = [
    /\bcomment\s+([a-z0-9]{2,24})\s+below\b/i,
    /\breply\s+["“]?([a-z0-9]{2,24})["”]?\b/i,
    /\bkeyword\s*:\s*([a-z0-9]{2,24})\b/i,
  ];
  for (const pattern of patterns) {
    const match = value.match(pattern);
    const keyword = normalizeRenderKeyword(match?.[1]);
    if (keyword) return keyword;
  }
  return null;
}

export function resolveRenderKeyword(input: {
  keyword?: string | null;
  script?: string | null;
  caption?: string | null;
  dmTemplate?: string | null;
}): string | null {
  return (
    extractRenderKeyword(input.script) ??
    extractRenderKeyword(input.dmTemplate) ??
    extractRenderKeyword(input.caption) ??
    normalizeRenderKeyword(input.keyword)
  );
}

export function formatRenderDownloadBaseName(input: {
  companyId: CompanyId;
  variantId: string;
  keyword?: string | null;
  date: Date;
}): string {
  const keyword = normalizeRenderKeyword(input.keyword) ?? FALLBACK_KEYWORD;
  const suffix =
    keyword === FALLBACK_KEYWORD
      ? `-${input.companyId}-${input.variantId.slice(0, 48)}`
      : "";
  return `${keyword}-${formatRenderDateStamp(input.date)}${suffix}`;
}

function section(title: string, value: string | undefined | null): string {
  const body = value?.trim() || "";
  return `${title}:\n${body || "(not provided)"}`;
}

export async function writeRenderedPostTextFile(input: {
  companyId: CompanyId;
  variantId: string;
  scope?: RenderOutputScope;
  title?: string | null;
  keyword?: string | null;
  script?: string | null;
  caption?: string | null;
  dmTemplate?: string | null;
  sourceUrl?: string | null;
  renderedAt?: string | null;
}): Promise<RenderPostTextInfo> {
  const renderedAt = input.renderedAt ?? new Date().toISOString();
  const renderedDate = new Date(renderedAt);
  const keyword = resolveRenderKeyword({
    keyword: input.keyword,
    script: input.script,
    caption: input.caption,
    dmTemplate: input.dmTemplate,
  });
  const videoFilename = `${formatRenderDownloadBaseName({
    companyId: input.companyId,
    variantId: input.variantId,
    keyword,
    date: Number.isNaN(renderedDate.valueOf()) ? new Date() : renderedDate,
  })}.mp4`;

  const filePath = getGeneratedRenderPostTextPath(
    input.companyId,
    input.variantId,
    input.scope,
  );
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(
    filePath,
    [
      section("TITLE", input.title),
      section("KEYWORD", keyword),
      section("VIDEO", videoFilename),
      section("CAPTION", input.caption),
      section("DM TEMPLATE", input.dmTemplate),
      section("SOURCE", input.sourceUrl),
      section("RENDERED AT", renderedAt),
      "",
    ].join("\n\n"),
    "utf8",
  );

  return {
    title: input.title ?? undefined,
    keyword: keyword ?? undefined,
    caption: input.caption ?? undefined,
    dmTemplate: input.dmTemplate ?? undefined,
    sourceUrl: input.sourceUrl ?? undefined,
    renderedAt,
    videoFilename,
  };
}

function readBlock(raw: string, label: string): string | undefined {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = raw.match(new RegExp(`${escaped}:\\n([\\s\\S]*?)(?:\\n\\n[A-Z][A-Z ]+:\\n|$)`));
  const value = match?.[1]?.trim();
  return value && value !== "(not provided)" ? value : undefined;
}

export async function readRenderedPostTextInfo(
  companyId: CompanyId,
  variantId: string,
  scope: RenderOutputScope = "production",
): Promise<RenderPostTextInfo | null> {
  try {
    const raw = await readFile(
      getGeneratedRenderPostTextPath(companyId, variantId, scope),
      "utf8",
    );
    return {
      title: readBlock(raw, "TITLE"),
      keyword: normalizeRenderKeyword(readBlock(raw, "KEYWORD")) ?? undefined,
      videoFilename: readBlock(raw, "VIDEO"),
      caption: readBlock(raw, "CAPTION"),
      dmTemplate: readBlock(raw, "DM TEMPLATE"),
      sourceUrl: readBlock(raw, "SOURCE"),
      renderedAt: readBlock(raw, "RENDERED AT"),
    };
  } catch {
    return null;
  }
}
