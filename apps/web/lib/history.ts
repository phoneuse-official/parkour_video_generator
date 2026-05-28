import "server-only";

import { mkdir, readFile, writeFile } from "node:fs/promises";

import type { CompanyId } from "@/config/brand";
import { GENERATED_HISTORY_DIR, HISTORY_PATH } from "@/lib/generatedPaths";
import type { HistoryEntry, LinkedinPost, ViralRewriteAcceptedResponse } from "./types";

function toId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function ensureGeneratedDir() {
  await mkdir(GENERATED_HISTORY_DIR, { recursive: true });
}

export async function readHistory(): Promise<HistoryEntry[]> {
  await ensureGeneratedDir();
  try {
    const raw = await readFile(HISTORY_PATH, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

async function writeHistory(entries: HistoryEntry[]) {
  await ensureGeneratedDir();
  await writeFile(HISTORY_PATH, JSON.stringify(entries, null, 2));
}

export async function appendHistoryEntry(
  post: LinkedinPost,
  rewrite: ViralRewriteAcceptedResponse,
): Promise<HistoryEntry> {
  const entries = await readHistory();
  const entry: HistoryEntry = {
    id: toId(),
    createdAt: new Date().toISOString(),
    companyId: rewrite.companyId,
    sourceUrl: post.sourceUrl ?? null,
    authorName: post.authorName,
    companyName: post.companyName,
    postText: post.postText,
    recommendedVariantId: rewrite.recommendedVariantId,
    variants: rewrite.variants,
    selectedScript: null,
    renderedAt: null,
    outputFile: null,
  };

  entries.unshift(entry);
  await writeHistory(entries.slice(0, 30));
  return entry;
}

export async function updateHistorySelection(params: {
  companyId: CompanyId;
  sourceUrl?: string | null;
  postText?: string | null;
  selectedScript: string;
  outputFile?: string | null;
  renderedAt?: string | null;
}) {
  const entries = await readHistory();
  const entry = entries.find(
    (item) =>
      item.companyId === params.companyId &&
      ((params.sourceUrl && item.sourceUrl === params.sourceUrl) ||
        (params.postText && item.postText === params.postText)),
  );

  if (!entry) {
    return;
  }

  entry.selectedScript = params.selectedScript;
  if (params.outputFile) {
    entry.outputFile = params.outputFile;
  }
  if (params.renderedAt) {
    entry.renderedAt = params.renderedAt;
  }

  await writeHistory(entries);
}
