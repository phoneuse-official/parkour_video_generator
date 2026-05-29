import "server-only";

import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import {
  KEYWORD_REGISTRY_PATH,
  writeGeneratedJsonAtomically,
} from "@/lib/generatedPaths";
import type { ViralScriptVariant } from "@/lib/types";

const SEEDED_KEYWORDS = [
  "WASHING",
  "TIERS",
  "SALARY",
  "NORM",
  "AGENT",
  "TOKENS",
  "HIRE",
  "BROKEN",
  "SKILLS",
  "CAPITAL",
  "RULE70",
  "NVIDIA",
  "SWAP",
];
const RESERVED_KEYWORDS = new Set([
  "AND",
  "ARE",
  "BELOW",
  "COMMENT",
  "FOR",
  "FROM",
  "KEYWORD",
  "REPLY",
  "THE",
  "THIS",
  "WITH",
  "YOU",
  "YOUR",
]);

type KeywordRegistryFile = {
  version: 1;
  seededKeywords: string[];
  renderedKeywords: Array<{
    keyword: string;
    companyId: string;
    variantId: string;
    candidateId?: string;
    registeredAt: string;
  }>;
};

function normalizeKeyword(value: string | undefined | null): string | null {
  const keyword = value?.trim().toUpperCase();
  return keyword && /^[A-Z0-9]{3,10}$/.test(keyword) && !RESERVED_KEYWORDS.has(keyword)
    ? keyword
    : null;
}

function blankRegistry(): KeywordRegistryFile {
  return {
    version: 1,
    seededKeywords: SEEDED_KEYWORDS,
    renderedKeywords: [],
  };
}

async function readRegistry(): Promise<KeywordRegistryFile> {
  try {
    const parsed = JSON.parse(await readFile(KEYWORD_REGISTRY_PATH, "utf8")) as Partial<KeywordRegistryFile>;
    return {
      version: 1,
      seededKeywords: Array.isArray(parsed.seededKeywords)
        ? parsed.seededKeywords.map((item) => item.toUpperCase())
        : SEEDED_KEYWORDS,
      renderedKeywords: Array.isArray(parsed.renderedKeywords)
        ? parsed.renderedKeywords
            .map((item) => ({
              keyword: normalizeKeyword(item.keyword) ?? "",
              companyId: String(item.companyId ?? ""),
              variantId: String(item.variantId ?? ""),
              candidateId: typeof item.candidateId === "string" ? item.candidateId : undefined,
              registeredAt:
                typeof item.registeredAt === "string" ? item.registeredAt : new Date().toISOString(),
            }))
            .filter((item) => item.keyword)
        : [],
    };
  } catch {
    return blankRegistry();
  }
}

async function writeRegistry(registry: KeywordRegistryFile): Promise<void> {
  await mkdir(path.dirname(KEYWORD_REGISTRY_PATH), { recursive: true });
  await writeGeneratedJsonAtomically(KEYWORD_REGISTRY_PATH, registry);
}

export async function usedScriptKeywords(): Promise<string[]> {
  const registry = await readRegistry();
  return Array.from(
    new Set([
      ...registry.seededKeywords.map((item) => item.toUpperCase()),
      ...registry.renderedKeywords.map((item) => item.keyword.toUpperCase()),
    ]),
  );
}

export function extractVariantKeyword(variant: Pick<ViralScriptVariant, "keyword" | "script" | "cta">): string | null {
  return (
    normalizeKeyword(variant.keyword) ??
    normalizeKeyword(variant.cta?.match(/\bComment\s+([A-Z0-9]+)\s+below\b/)?.[1]) ??
    normalizeKeyword(variant.cta?.match(/\bReply\s+["“]?([A-Z0-9]+)["”]?\b/i)?.[1]) ??
    normalizeKeyword(variant.script.match(/\bComment\s+([A-Z0-9]+)\s+below\b/i)?.[1]) ??
    normalizeKeyword(variant.script.match(/\bReply\s+["“]?([A-Z0-9]+)["”]?\b/i)?.[1])
  );
}

export async function registerRenderedKeyword(params: {
  keyword?: string | null;
  companyId: string;
  variantId: string;
  candidateId?: string;
  readyToPost: boolean;
}): Promise<void> {
  const keyword = normalizeKeyword(params.keyword);
  if (!keyword || !params.readyToPost) {
    return;
  }

  const registry = await readRegistry();
  if (
    registry.renderedKeywords.some(
      (item) => item.keyword === keyword && item.companyId === params.companyId && item.variantId === params.variantId,
    )
  ) {
    return;
  }

  registry.renderedKeywords.push({
    keyword,
    companyId: params.companyId,
    variantId: params.variantId,
    candidateId: params.candidateId,
    registeredAt: new Date().toISOString(),
  });
  await writeRegistry(registry);
}
