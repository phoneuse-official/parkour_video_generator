/**
 * Syncs the curated Dapital B-roll library into a Twelve Labs Marengo index
 * for semantic search. Only clips referenced by the approved manifests are
 * ever uploaded — never the whole broll_library tree.
 *
 * DRY RUN by default (prints what would upload and the total size). Uploads
 * cost money and index storage: pass --apply to actually upload, and use
 * --limit to bound a run (default 25 clips per run).
 *
 * Usage (react-server condition required):
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/sync-twelvelabs-broll-index.ts [--apply] [--limit 25] [--create-index]
 *
 * The Twelve Labs video id <-> local clip mapping is written incrementally to
 * .local/twelvelabs-broll-index.json (TWELVELABS_BROLL_MAP_FILE to override).
 * If TWELVELABS_BROLL_INDEX_ID is unset, pass --create-index once and copy
 * the printed id into .env.local.
 */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

import { loadEnvFiles } from "@/lib/_node/loadEnv";
import {
  createTwelveLabsIndex,
  createVideoIndexingTask,
  getVideoIndexingTask,
} from "@/lib/_node/twelveLabsClient";
import { isTwelveLabsConfigured } from "@/lib/_node/twelveLabsConfig";
import { listAllDapitalLibraryClips } from "@/lib/dapitalBrollLibrary";
import {
  brandForClipId,
  brollIndexMapPath,
  readBrollIndexMap,
  writeBrollIndexMap,
  type BrollIndexMap,
  type BrollLibraryBrand,
} from "@/lib/twelveLabsBrollSearch";

const execFileAsync = promisify(execFile);

const MIN_INDEXABLE_SEC = 4; // Marengo cannot index clips shorter than 4s.
const POLL_INTERVAL_MS = 20_000;
const POLL_TIMEOUT_MS = 15 * 60_000;

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function probeDurationSec(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    return Number.parseFloat(stdout.trim()) || 0;
  } catch {
    return 0;
  }
}

// Marengo rejects videos below 360x360 with video_resolution_too_low.
const MIN_INDEXABLE_EDGE_PX = 360;

async function probeMinEdgePx(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height",
      "-of", "csv=p=0",
      filePath,
    ]);
    const [width, height] = stdout.trim().split(",").map((value) => Number.parseInt(value, 10) || 0);
    return Math.min(width, height);
  } catch {
    return 0;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<number> {
  await loadEnvFiles();
  if (!isTwelveLabsConfigured()) {
    console.error("TWELVELABS_API_KEY is not configured in .env/.env.local.");
    return 1;
  }
  const apply = process.argv.includes("--apply");
  const limit = Math.max(1, Number.parseInt(argValue("--limit") ?? "25", 10) || 25);

  const existingMap = await readBrollIndexMap();
  const dapitalIndexId = process.env.TWELVELABS_BROLL_INDEX_ID?.trim() ||
    existingMap?.indexes?.dapital ||
    existingMap?.indexId ||
    "";
  const map: BrollIndexMap = existingMap ?? { videos: [] };
  // Each Twelve Labs index caps at ~100 videos on the current plan, so every
  // brand gets its own index; the legacy single indexId becomes dapital's.
  map.indexes = { dapital: dapitalIndexId || undefined, ...(map.indexes ?? {}) };
  if (dapitalIndexId) {
    map.indexes.dapital = dapitalIndexId;
  }

  async function indexFor(brand: BrollLibraryBrand): Promise<string | null> {
    const overflow = map.overflowIndexes?.[brand] ?? [];
    if (overflow.length > 0) {
      return overflow[overflow.length - 1]; // Uploads target the newest index.
    }
    const existing = map.indexes?.[brand];
    if (existing) {
      return existing;
    }
    if (!apply) {
      return null; // Dry runs never create indexes.
    }
    const created = await createTwelveLabsIndex({ indexName: `parkourforge-broll-${brand}` });
    console.log(`Created Marengo index for ${brand}: ${created}`);
    map.indexes = { ...(map.indexes ?? {}), [brand]: created };
    await writeBrollIndexMap(map);
    return created;
  }

  /** The plan caps each index at ~100 videos; when the newest brand index is
   * full, spill over into parkourforge-broll-<brand>-<n>. */
  async function createOverflowIndex(brand: BrollLibraryBrand): Promise<string> {
    const overflow = map.overflowIndexes?.[brand] ?? [];
    const suffix = overflow.length + 2;
    const created = await createTwelveLabsIndex({ indexName: `parkourforge-broll-${brand}-${suffix}` });
    console.log(`Created overflow Marengo index for ${brand}: ${created} (#${suffix})`);
    map.overflowIndexes = { ...(map.overflowIndexes ?? {}), [brand]: [...overflow, created] };
    await writeBrollIndexMap(map);
    return created;
  }

  function isCapacityError(error: unknown): boolean {
    return /index_capacity_exceeded/i.test(error instanceof Error ? error.message : String(error));
  }
  const indexedPaths = new Map(map.videos.map((entry) => [entry.absolutePath, entry]));

  const clips = await listAllDapitalLibraryClips();
  const seenPaths = new Set<string>();
  const pending: Array<{ clip: (typeof clips)[number]; sizeBytes: number; durationSec: number }> = [];
  let skippedShort = 0;
  let skippedMissing = 0;
  let skippedNonVideo = 0;
  let skippedLowRes = 0;

  for (const clip of clips) {
    if (seenPaths.has(clip.absolutePath)) {
      continue; // The same file can appear in multiple manifests.
    }
    seenPaths.add(clip.absolutePath);
    if (!/\.(mp4|mov|webm)$/i.test(clip.absolutePath)) {
      skippedNonVideo += 1;
      continue;
    }
    const existing = indexedPaths.get(clip.absolutePath);
    const fileStats = await stat(clip.absolutePath).catch(() => null);
    if (!fileStats) {
      skippedMissing += 1;
      continue;
    }
    if (existing && existing.sizeBytes === fileStats.size) {
      continue; // Already indexed and unchanged.
    }
    const durationSec = clip.durationSec ?? (await probeDurationSec(clip.absolutePath));
    if (durationSec < MIN_INDEXABLE_SEC) {
      skippedShort += 1;
      continue;
    }
    const minEdgePx = await probeMinEdgePx(clip.absolutePath);
    if (minEdgePx > 0 && minEdgePx < MIN_INDEXABLE_EDGE_PX) {
      skippedLowRes += 1;
      continue;
    }
    pending.push({ clip, sizeBytes: fileStats.size, durationSec });
  }

  const batch = pending.slice(0, limit);
  const totalMb = batch.reduce((sum, item) => sum + item.sizeBytes, 0) / (1024 * 1024);
  console.log(
    `Library: ${clips.length} manifest entries, ${map.videos.length} already indexed, ` +
      `${pending.length} to upload (${skippedShort} too short, ${skippedLowRes} low-res, ${skippedNonVideo} non-video, ${skippedMissing} missing).`,
  );
  console.log(`This run: ${batch.length} clips, ${totalMb.toFixed(1)} MB total (limit ${limit}).`);
  if (!apply) {
    for (const item of batch) {
      console.log(
        `  would upload ${item.clip.clipId} (${(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB, ${item.durationSec.toFixed(1)}s, slots: ${item.clip.slotTypes.join("/")})`,
      );
    }
    console.log("Dry run only — re-run with --apply to upload.");
    return 0;
  }

  let uploaded = 0;
  let failed = 0;
  for (const item of batch) {
    try {
      console.log(`Uploading ${item.clip.clipId} (${(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB)...`);
      const brand = brandForClipId(item.clip.clipId);
      const brandIndexId = await indexFor(brand);
      if (!brandIndexId) {
        failed += 1;
        console.error(`  ${item.clip.clipId}: no index for brand ${brand}`);
        continue;
      }
      const metadata = {
        clipId: item.clip.clipId,
        slotTypes: item.clip.slotTypes.join(","),
      };
      let task;
      try {
        task = await createVideoIndexingTask({
          indexId: brandIndexId,
          filePath: item.clip.absolutePath,
          userMetadata: metadata,
        });
      } catch (error) {
        if (!isCapacityError(error)) {
          throw error;
        }
        const overflowIndexId = await createOverflowIndex(brand);
        task = await createVideoIndexingTask({
          indexId: overflowIndexId,
          filePath: item.clip.absolutePath,
          userMetadata: metadata,
        });
      }
      const startedAt = Date.now();
      let videoId = task.videoId;
      let status = "pending";
      while (Date.now() - startedAt < POLL_TIMEOUT_MS) {
        const polled = await getVideoIndexingTask({ taskId: task.taskId });
        status = polled.status ?? status;
        videoId = polled.videoId ?? videoId;
        if (status === "ready" || status === "failed") {
          break;
        }
        await sleep(POLL_INTERVAL_MS);
      }
      if (status !== "ready" || !videoId) {
        failed += 1;
        console.error(`  ${item.clip.clipId}: indexing ${status} (task ${task.taskId})`);
        continue;
      }
      map.videos = map.videos.filter((entry) => entry.absolutePath !== item.clip.absolutePath);
      map.videos.push({
        videoId,
        clipId: item.clip.clipId,
        brand: brandForClipId(item.clip.clipId),
        absolutePath: item.clip.absolutePath,
        sizeBytes: item.sizeBytes,
        durationSec: item.durationSec,
        slotTypes: item.clip.slotTypes,
        semanticTags: item.clip.semanticTags,
        indexedAt: new Date().toISOString(),
      });
      await writeBrollIndexMap(map);
      uploaded += 1;
      console.log(`  ${item.clip.clipId}: ready (video ${videoId})`);
    } catch (error) {
      failed += 1;
      console.error(
        `  ${item.clip.clipId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  console.log(
    `Done: ${uploaded} uploaded, ${failed} failed, ${pending.length - batch.length} remaining. Map: ${brollIndexMapPath()}`,
  );
  return failed > 0 && uploaded === 0 ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  },
);
