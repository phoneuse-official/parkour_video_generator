import "server-only";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { xaiStructuredOutput } from "@/lib/_node/xaiClient";
import { openaiStructuredOutput } from "@/lib/openai";
import { DISCOVERY_DATA_DIR } from "./paths";

export type CandidateTranslationInput = {
  candidateId: string;
  companyId: string;
  hook: string;
  sourcePain: string;
  reason: string;
  sourceText: string;
};

export type CandidateTranslation = {
  candidateId: string;
  hook: string;
  sourcePain: string;
  reason: string;
  sourceSummary: string;
};

type TranslationCache = {
  version: 1;
  entries: Record<string, CandidateTranslation>;
};

type TranslationResponse = {
  translations: CandidateTranslation[];
};

type TranslationDeps = {
  cachePath?: string;
  translateBatch?: (inputs: CandidateTranslationInput[]) => Promise<CandidateTranslation[]>;
};

const DEFAULT_CACHE_PATH = path.join(DISCOVERY_DATA_DIR, "candidate-translations.json");

const translationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["translations"],
  properties: {
    translations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["candidateId", "hook", "sourcePain", "reason", "sourceSummary"],
        properties: {
          candidateId: { type: "string" },
          hook: { type: "string" },
          sourcePain: { type: "string" },
          reason: { type: "string" },
          sourceSummary: { type: "string" },
        },
      },
    },
  },
} satisfies Record<string, unknown>;

function bounded(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

export function normalizeCandidateTranslationInput(input: CandidateTranslationInput): CandidateTranslationInput {
  return {
    candidateId: bounded(input.candidateId, 180),
    companyId: bounded(input.companyId, 80),
    hook: bounded(input.hook, 500),
    sourcePain: bounded(input.sourcePain, 700),
    reason: bounded(input.reason, 700),
    sourceText: bounded(input.sourceText, 1_400),
  };
}

export function candidateTranslationCacheKey(input: CandidateTranslationInput): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(normalizeCandidateTranslationInput(input)))
    .digest("hex");
}

async function readCache(cachePath: string): Promise<TranslationCache> {
  try {
    const parsed = JSON.parse(await fs.readFile(cachePath, "utf8")) as Partial<TranslationCache>;
    return parsed.version === 1 && parsed.entries && typeof parsed.entries === "object"
      ? { version: 1, entries: parsed.entries }
      : { version: 1, entries: {} };
  } catch {
    return { version: 1, entries: {} };
  }
}

async function writeCache(cachePath: string, entries: Record<string, CandidateTranslation>): Promise<void> {
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const latest = await readCache(cachePath);
  const payload: TranslationCache = { version: 1, entries: { ...latest.entries, ...entries } };
  const temporaryPath = `${cachePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await fs.rename(temporaryPath, cachePath);
}

function validTranslation(
  value: CandidateTranslation,
  expectedIds: Set<string>,
): value is CandidateTranslation {
  return Boolean(
    value &&
    expectedIds.has(value.candidateId) &&
    typeof value.hook === "string" &&
    typeof value.sourcePain === "string" &&
    typeof value.reason === "string" &&
    typeof value.sourceSummary === "string",
  );
}

async function providerTranslateBatch(inputs: CandidateTranslationInput[]): Promise<CandidateTranslation[]> {
  const prompt = [
    "Translate these social-content candidate summaries into concise Simplified Chinese for a Chinese-only video operator.",
    "Preserve brand names, product names, handles, URLs, dates, numbers, and factual uncertainty exactly.",
    "Do not add facts or recommendations. Empty source fields must stay empty.",
    "hook: natural headline, at most 80 Chinese characters.",
    "sourcePain and reason: at most 120 Chinese characters each.",
    "sourceSummary: summarize sourceText faithfully in at most 180 Chinese characters.",
    `INPUT_JSON=${JSON.stringify(inputs)}`,
  ].join("\n");
  const options = {
    prompt,
    schemaName: "candidate_chinese_translations",
    schema: translationSchema,
    maxOutputTokens: 7_000,
    temperature: 0.1,
  };
  try {
    const response = await openaiStructuredOutput<TranslationResponse>(options);
    return response.translations;
  } catch (error) {
    if (!process.env.XAI_API_KEY) throw error;
    const response = await xaiStructuredOutput<TranslationResponse>(options);
    return response.translations;
  }
}

export async function translateCandidateSummaries(
  rawInputs: CandidateTranslationInput[],
  deps: TranslationDeps = {},
): Promise<CandidateTranslation[]> {
  const inputs = rawInputs.slice(0, 8).map(normalizeCandidateTranslationInput);
  const cachePath = deps.cachePath ?? DEFAULT_CACHE_PATH;
  const cache = await readCache(cachePath);
  const resolved = new Map<string, CandidateTranslation>();
  const missing: CandidateTranslationInput[] = [];

  for (const input of inputs) {
    const cached = cache.entries[candidateTranslationCacheKey(input)];
    if (cached?.candidateId === input.candidateId) resolved.set(input.candidateId, cached);
    else missing.push(input);
  }

  if (missing.length > 0) {
    const expectedIds = new Set(missing.map((input) => input.candidateId));
    const generated = await (deps.translateBatch ?? providerTranslateBatch)(missing);
    const cacheUpdates: Record<string, CandidateTranslation> = {};
    for (const translation of generated) {
      if (!validTranslation(translation, expectedIds)) continue;
      const input = missing.find((item) => item.candidateId === translation.candidateId);
      if (!input) continue;
      const normalized: CandidateTranslation = {
        candidateId: translation.candidateId,
        hook: bounded(translation.hook, 500),
        sourcePain: bounded(translation.sourcePain, 700),
        reason: bounded(translation.reason, 700),
        sourceSummary: bounded(translation.sourceSummary, 1_000),
      };
      resolved.set(normalized.candidateId, normalized);
      cacheUpdates[candidateTranslationCacheKey(input)] = normalized;
    }
    if (Object.keys(cacheUpdates).length > 0) await writeCache(cachePath, cacheUpdates);
  }

  return inputs.flatMap((input) => {
    const translation = resolved.get(input.candidateId);
    return translation ? [translation] : [];
  });
}
