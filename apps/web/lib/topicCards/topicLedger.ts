/**
 * Topic cards — usage ledger (7-day topic dedup across harvest runs).
 *
 * Mirrors the script-generation hook ledger's shingle approach: a topicKey is
 * the normalized shingle set of headline + primary URL. A candidate whose key
 * overlaps an in-window ledger entry above the similarity cutoff is dropped
 * pre-prompt so the distiller never re-pitches yesterday's topic. Bounded at
 * 500 entries; append is idempotent per (companyId, exact key, day).
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { topicCardsRuntimeDir, type TopicCompanyId } from "@/lib/topicCards/topicCardSchema";

export const TOPIC_LEDGER_MAX_ENTRIES = 500;
export const TOPIC_DEDUP_WINDOW_DAYS = 7;
export const TOPIC_DEDUP_SIMILARITY = 0.6;

export type TopicLedgerEntry = {
  companyId: TopicCompanyId;
  /** Normalized shingles of headline + primary source URL. */
  topicKey: string[];
  usedAt: string;
};

export function topicLedgerPath(dir = topicCardsRuntimeDir()): string {
  return path.join(dir, "ledger.json");
}

/** Headlines are short, so 3-word shingles (vs the script ledger's 4-word)
 * keep the sets discriminative; URLs contribute host+path tokens so the same
 * article re-surfacing under a rewritten headline still collides. */
export function topicKeyShingles(headline: string, primaryUrl: string): string[] {
  let urlWords: string[] = [];
  try {
    const parsed = new URL(primaryUrl);
    urlWords = `${parsed.hostname} ${parsed.pathname}`
      .toLowerCase()
      .replace(/^www\./, "")
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 1);
  } catch {
    // Bad URL: the headline alone still yields a usable key.
  }
  const words = [
    ...headline.toLowerCase().split(/[^a-z0-9%$.]+/).map((word) => word.replace(/[.%$]+$/g, "")).filter((word) => word.length > 1),
    ...urlWords,
  ];
  const shingles: string[] = [];
  for (let i = 0; i + 3 <= words.length; i += 1) {
    shingles.push(words.slice(i, i + 3).join(" "));
  }
  if (shingles.length === 0 && words.length > 0) {
    shingles.push(words.join(" "));
  }
  return shingles;
}

export function topicKeySimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const aSet = new Set(a);
  const bSet = new Set(b);
  let intersection = 0;
  for (const shingle of bSet) {
    if (aSet.has(shingle)) intersection += 1;
  }
  const union = aSet.size + bSet.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function isDuplicateTopicKey(
  key: readonly string[],
  ledger: readonly TopicLedgerEntry[],
  companyId: TopicCompanyId,
  now: Date,
  options: { windowDays?: number; similarity?: number } = {},
): boolean {
  const windowMs = (options.windowDays ?? TOPIC_DEDUP_WINDOW_DAYS) * 86_400_000;
  const cutoff = options.similarity ?? TOPIC_DEDUP_SIMILARITY;
  return ledger.some((entry) => {
    if (entry.companyId !== companyId) return false;
    const usedMs = Date.parse(entry.usedAt);
    if (!Number.isFinite(usedMs) || now.getTime() - usedMs > windowMs) return false;
    return topicKeySimilarity(key, entry.topicKey) > cutoff;
  });
}

/** Idempotent append: an identical key already recorded for the same company
 * on the same UTC day is skipped, so re-running the harvester after a partial
 * failure does not double-book the ledger. Result stays bounded. */
export function appendTopicLedgerEntries(
  ledger: readonly TopicLedgerEntry[],
  additions: readonly TopicLedgerEntry[],
): TopicLedgerEntry[] {
  const next = [...ledger];
  for (const addition of additions) {
    const additionDay = addition.usedAt.slice(0, 10);
    const additionKey = addition.topicKey.join("\n");
    const alreadyRecorded = next.some((entry) =>
      entry.companyId === addition.companyId &&
      entry.usedAt.slice(0, 10) === additionDay &&
      entry.topicKey.join("\n") === additionKey,
    );
    if (!alreadyRecorded) next.push(addition);
  }
  return next.slice(-TOPIC_LEDGER_MAX_ENTRIES);
}

function isLedgerEntry(value: unknown): value is TopicLedgerEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    (record.companyId === "dapital" || record.companyId === "cluely") &&
    Array.isArray(record.topicKey) &&
    record.topicKey.every((shingle) => typeof shingle === "string") &&
    typeof record.usedAt === "string" &&
    Number.isFinite(Date.parse(record.usedAt))
  );
}

/** Missing or corrupt ledger degrades to empty — dedup weakens for one run
 * instead of blocking the harvest. */
export async function readTopicLedger(filePath = topicLedgerPath()): Promise<TopicLedgerEntry[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  try {
    const parsed = JSON.parse(raw) as { entries?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter(isLedgerEntry).slice(-TOPIC_LEDGER_MAX_ENTRIES);
  } catch {
    return [];
  }
}

export async function writeTopicLedger(
  entries: readonly TopicLedgerEntry[],
  filePath = topicLedgerPath(),
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, `${JSON.stringify({ entries: entries.slice(-TOPIC_LEDGER_MAX_ENTRIES) }, null, 2)}\n`, "utf8");
  await rename(tmpPath, filePath);
}
