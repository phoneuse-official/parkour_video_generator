import type { GeneratedBackgroundVideo } from "@/config/backgroundVideos";
import type { SelectedBackgroundVideo } from "@/lib/types";

// Kept in sync with lib/backgroundSelection.ts (server-only, so it cannot be
// imported here — this module is also reached from pages-router contexts).
const BLOCKED_BACKGROUND_SERIES = ["205", "206", "207", "215", "219"];
const BLOCKED_BACKGROUND_NAME_PREFIXES = ["FORTNITE_", "STEEP_"];

function isBlockedBackgroundId(backgroundId: string): boolean {
  return (
    BLOCKED_BACKGROUND_SERIES.some((prefix) => backgroundId.startsWith(`background-${prefix}-`)) ||
    BLOCKED_BACKGROUND_NAME_PREFIXES.some((prefix) => backgroundId.startsWith(prefix))
  );
}

export function stableBackgroundIndex(seed: string, count: number): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % Math.max(1, count);
}

export function generatedBackgroundFileName(path: string): string | null {
  const match = /^\/generated\/backgrounds\/([a-zA-Z0-9._-]+\.mp4)$/.exec(path);
  return match?.[1] ?? null;
}

export function isRemoteBackgroundPath(path: string): boolean {
  return /^https?:\/\//i.test(path);
}

export function pickCachedBackgroundFallback(params: {
  requested: SelectedBackgroundVideo;
  cachedFiles: string[];
  backgroundVideos: GeneratedBackgroundVideo[];
  qualityById: Record<string, number>;
}): SelectedBackgroundVideo | null {
  const options = params.cachedFiles
    .filter((file) => /^background-[\w-]+\.mp4$/.test(file))
    // The fallback must respect the third-person-human blacklist too — it
    // used to hand out Steep rider clips when a combo clip was missing.
    .filter((file) => !isBlockedBackgroundId(file.replace(/\.mp4$/, "")))
    .map((file) => {
      const id = file.replace(/\.mp4$/, "");
      const config = params.backgroundVideos.find((item) => item.id === id) ?? {
        id,
        path: `/generated/backgrounds/${file}`,
        durationSec: Math.max(120, params.requested.startSec + 60),
      };
      return { config, file };
    });

  if (options.length === 0) {
    return null;
  }

  const ranked = options
    .map((option) => ({
      ...option,
      quality: params.qualityById[option.config.id] ?? 60,
    }))
    .sort((left, right) => right.quality - left.quality || left.file.localeCompare(right.file));
  const goodOptions = ranked.filter((option) => option.quality >= 70);
  const pool = goodOptions.length > 0 ? goodOptions : ranked;
  const picked = pool[stableBackgroundIndex(
    `${params.requested.id}:${params.requested.startSec}`,
    pool.length,
  )];
  const maxStartSec = Math.max(0, picked.config.durationSec - 120);
  const startUnit =
    stableBackgroundIndex(
      `${params.requested.id}:${params.requested.startSec}:${picked.config.id}:start`,
      10_000,
    ) / 10_000;
  const startSec = maxStartSec > 12 ? 12 + startUnit * (maxStartSec - 12) : 0;

  return {
    id: picked.config.id,
    path: `/generated/backgrounds/${picked.file}`,
    startSec,
    durationSec: picked.config.durationSec,
  };
}
