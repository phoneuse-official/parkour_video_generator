import { readFile, rename, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import {
  searchTwelveLabsIndex,
  type TwelveLabsSearchHit,
} from "@/lib/_node/twelveLabsClient";
import { isTwelveLabsConfigured } from "@/lib/_node/twelveLabsConfig";
import { listPlaybookCompanyIds, loadBrandPlaybook } from "@/lib/brandPlaybook";

/**
 * Local join table between Twelve Labs video ids and curated library clips.
 * Written incrementally by scripts/sync-twelvelabs-broll-index.ts; lives in
 * the gitignored .local dir because it references machine-local paths.
 */

/** Widened to plain strings so playbook-onboarded brands flow through
 * without code changes; kept as an exported alias for compatibility. */
export type BrollLibraryBrand = string;

export type BrollIndexMapEntry = {
  videoId: string;
  clipId: string;
  brand?: BrollLibraryBrand;
  absolutePath: string;
  sizeBytes: number;
  durationSec?: number;
  slotTypes: string[];
  semanticTags: string[];
  indexedAt: string;
};

export type BrollIndexMap = {
  /** Legacy single-index field; superseded by `indexes` (per brand — the
   * Twelve Labs plan caps each index at ~100 videos). */
  indexId?: string;
  indexes?: Partial<Record<BrollLibraryBrand, string>>;
  /** Spillover indexes created when a brand's primary index hits the
   * ~100-video plan cap. Uploads target the last one; search fans out
   * across primary + overflow. */
  overflowIndexes?: Partial<Record<BrollLibraryBrand, string[]>>;
  videos: BrollIndexMapEntry[];
};

export function brandForClipId(clipId: string): BrollLibraryBrand {
  // Playbooks route clips to their brand by clip-id prefix (longest prefix
  // wins so e.g. "cluelypro" could coexist with "cluely"); the legacy
  // cluely/dapital rule stays as the fallback for unprefixed clips.
  let best: { brand: string; prefix: string } | null = null;
  for (const companyId of listPlaybookCompanyIds()) {
    const prefix = loadBrandPlaybook(companyId)?.library.clipIdPrefix;
    if (prefix && clipId.startsWith(prefix) && (!best || prefix.length > best.prefix.length)) {
      best = { brand: companyId, prefix };
    }
  }
  if (best) {
    return best.brand;
  }
  return clipId.startsWith("cluely") ? "cluely" : "dapital";
}

export function indexIdForBrand(map: BrollIndexMap, brand: BrollLibraryBrand): string | null {
  if (map.indexes?.[brand]) {
    return map.indexes[brand] ?? null;
  }
  // Legacy maps predate per-brand indexes and were dapital-only.
  return brand === "dapital" ? map.indexId ?? null : null;
}

/** Primary + overflow index ids for a brand, in creation order. */
export function indexIdsForBrand(map: BrollIndexMap, brand: BrollLibraryBrand): string[] {
  const primary = indexIdForBrand(map, brand);
  const overflow = map.overflowIndexes?.[brand] ?? [];
  return [...(primary ? [primary] : []), ...overflow];
}

export function brollIndexMapPath(): string {
  return process.env.TWELVELABS_BROLL_MAP_FILE?.trim() ||
    path.join(process.cwd(), ".local", "twelvelabs-broll-index.json");
}

export async function readBrollIndexMap(): Promise<BrollIndexMap | null> {
  try {
    const parsed = JSON.parse(await readFile(brollIndexMapPath(), "utf8")) as BrollIndexMap;
    if (Array.isArray(parsed.videos) && (typeof parsed.indexId === "string" || parsed.indexes)) {
      return parsed;
    }
  } catch {
  }
  return null;
}

export async function writeBrollIndexMap(map: BrollIndexMap): Promise<void> {
  const filePath = brollIndexMapPath();
  await mkdir(path.dirname(filePath), { recursive: true }).catch(() => {});
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tempPath, JSON.stringify(map, null, 2), "utf8");
  await rename(tempPath, filePath);
}

export async function resolveBrollIndexId(): Promise<string | null> {
  await loadEnvFiles();
  const fromEnv = process.env.TWELVELABS_BROLL_INDEX_ID?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const map = await readBrollIndexMap();
  return map?.indexId ?? null;
}

function isTestRuntime(): boolean {
  return process.env.NODE_ENV === "test" ||
    process.env.npm_lifecycle_event === "test" ||
    process.env.NODE_TEST_CONTEXT === "child-v8";
}

export type LibrarySearchHit = {
  clipId: string;
  absolutePath: string;
  videoId: string;
  startSec: number;
  endSec: number;
  /** Normalized 0-1, higher is better (derived from rank/score). */
  relevance: number;
  slotTypes: string[];
  semanticTags: string[];
  durationSec?: number;
};

export function joinHitsToLibrary(
  hits: TwelveLabsSearchHit[],
  map: BrollIndexMap,
): LibrarySearchHit[] {
  const byVideoId = new Map(map.videos.map((entry) => [entry.videoId, entry]));
  const joined: LibrarySearchHit[] = [];
  hits.forEach((hit, index) => {
    const entry = byVideoId.get(hit.videoId);
    if (!entry) {
      return;
    }
    // The API already orders results by relevance, so position is the one
    // signal present on every hit; deriving relevance purely from it keeps
    // the 0-1 scale monotonic (mixing in the optional per-hit score would
    // let an unscored hit outrank a scored one).
    const relevance = Math.max(0.05, 0.98 - index * 0.08);
    joined.push({
      clipId: entry.clipId,
      absolutePath: entry.absolutePath,
      videoId: hit.videoId,
      startSec: hit.startSec,
      endSec: hit.endSec,
      relevance,
      slotTypes: entry.slotTypes,
      semanticTags: entry.semanticTags,
      durationSec: entry.durationSec,
    });
  });
  return joined;
}

/**
 * Semantic search over the curated, pre-indexed B-roll library. Safe by
 * construction: returns [] (never throws) when the index is not configured,
 * the mapping file is missing, in test runs, or on any API failure — callers
 * always keep their keyword-based fallback path.
 */
export async function searchBrollLibrary(params: {
  query: string;
  limit?: number;
  brand?: BrollLibraryBrand;
  deps?: { search?: typeof searchTwelveLabsIndex };
}): Promise<LibrarySearchHit[]> {
  const query = params.query.trim();
  if (!query) {
    return [];
  }
  const search = params.deps?.search;
  if (!search && isTestRuntime()) {
    return [];
  }
  await loadEnvFiles();
  if (!search && !isTwelveLabsConfigured()) {
    return [];
  }
  const map = await readBrollIndexMap();
  if (!map || map.videos.length === 0) {
    return [];
  }
  const brand = params.brand ?? "dapital";
  const envOverride = brand === "dapital" ? process.env.TWELVELABS_BROLL_INDEX_ID?.trim() : undefined;
  const indexIds = indexIdsForBrand(map, brand);
  if (envOverride && !indexIds.includes(envOverride)) {
    indexIds.unshift(envOverride);
  }
  if (indexIds.length === 0) {
    return [];
  }
  try {
    const searchImpl = search ?? searchTwelveLabsIndex;
    const pageLimit = Math.max(1, Math.min(50, (params.limit ?? 8) * 2));
    const perIndex = await Promise.all(
      indexIds.map((indexId) =>
        searchImpl({ indexId, queryText: query, pageLimit }).catch(() => [] as TwelveLabsSearchHit[]),
      ),
    );
    // Interleave by per-index rank so a rank-0 hit from an overflow index is
    // not buried behind every hit of the primary index.
    const merged: TwelveLabsSearchHit[] = [];
    const longest = Math.max(...perIndex.map((hits) => hits.length));
    for (let rank = 0; rank < longest; rank += 1) {
      for (const hits of perIndex) {
        if (hits[rank]) {
          merged.push(hits[rank]);
        }
      }
    }
    return joinHitsToLibrary(merged, map)
      .filter((hit) => brandForClipId(hit.clipId) === brand)
      .slice(0, params.limit ?? 8);
  } catch (error) {
    console.warn(
      "[twelveLabsBrollSearch] search failed, falling back to keyword selection:",
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
}
