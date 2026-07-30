import "server-only";

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { BACKGROUND_VIDEOS, type BackgroundVideo } from "@/config/backgroundVideos";
import type { CompanyId } from "@/config/brand";
import {
  backgroundPenalty,
  type CreativeUsageRecord,
} from "@/lib/creativeDiversity";
import { getCompositionDurationFrames } from "@/lib/compositionTiming";
import { seededIndex } from "@/lib/openingDiversification";
import type {
  FrameSegment,
  SelectedBackgroundClip,
  SelectedBackgroundVideo,
} from "@/lib/types";

const BACKGROUND_SAFETY_MARGIN_SEC = 1;
const LOCAL_BACKGROUND_CLIP_SEC = 5;
const BLOCKED_LOCAL_BACKGROUND_IDS = new Set([
  // Black/dim end slate in the local parkour pool; surfaced in Dapital frame QA.
  "background-210-006",
]);

/** Series whose clips show a THIRD-PERSON HUMAN/humanoid character: the
 * figure — especially mid-motion with blur — reads exactly like a
 * keying-residue ghost behind the panel (operator complaints: Steep
 * snowboarder in background-205-011; Fortnite skin in
 * FORTNITE_PARKOUR_vertical_bg_part_052). First-person parkour (MINECRAFT_*)
 * and vehicle footage (GTA_*) are fine; ROBLOX_/SUBWAY_ cartoon avatars are
 * operator-endorsed formats and stay. Keep in sync with the remix worker's
 * BACKGROUND_HUMAN_SERIES / BACKGROUND_HUMAN_NAME_PREFIXES. */
const BLOCKED_BACKGROUND_SERIES = ["205", "206", "207", "215", "219"];
const BLOCKED_BACKGROUND_NAME_PREFIXES = ["FORTNITE_", "STEEP_"];

function hasThirdPersonHuman(backgroundId: string): boolean {
  return (
    BLOCKED_BACKGROUND_SERIES.some((prefix) => backgroundId.startsWith(`background-${prefix}-`)) ||
    BLOCKED_BACKGROUND_NAME_PREFIXES.some((prefix) => backgroundId.startsWith(prefix))
  );
}

/** Exported for the cached-background fallback picker, which used to bypass
 * the blacklist entirely (a Steep rider clip reached a cluely render via the
 * missing-clip fallback, 2026-07-06). */
export function isBlockedBackgroundId(backgroundId: string): boolean {
  return hasThirdPersonHuman(backgroundId);
}
const LOCAL_BACKGROUND_DIR =
  process.env.PARKOUR_BACKGROUNDS_DIR?.trim() ||
  "/Users/abdullaababakre/Desktop/backgrounds";

function localBackgroundVideos(): BackgroundVideo[] {
  if (process.env.DISABLE_LOCAL_DESKTOP_BACKGROUNDS === "1" || !existsSync(LOCAL_BACKGROUND_DIR)) {
    return [];
  }
  try {
    return readdirSync(LOCAL_BACKGROUND_DIR, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => /\.(mp4|mov|m4v)$/i.test(name) && !name.startsWith("._"))
      .sort()
      .filter((name) => !BLOCKED_LOCAL_BACKGROUND_IDS.has(name.replace(/\.(mp4|mov|m4v)$/i, "")))
      .map((name) => {
        const id = name.replace(/\.(mp4|mov|m4v)$/i, "");
        const durationSec = LOCAL_BACKGROUND_CLIP_SEC;
        return {
          id,
          path: path.join(LOCAL_BACKGROUND_DIR, name),
          durationSec,
          usableStartSec: 0,
          usableEndSec: durationSec,
          tags: ["local_desktop_background", "minecraft_parkour"],
        };
      });
  } catch (error) {
    console.warn(
      `[backgroundSelection] Failed to read local backgrounds from ${LOCAL_BACKGROUND_DIR}:`,
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
}

function backgroundPool(): BackgroundVideo[] {
  const local = localBackgroundVideos();
  return local.length > 0 ? local : BACKGROUND_VIDEOS;
}

function randomItem<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

/** PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1.3): with a seed
 * key the previously unseeded tie-breaks become deterministic — same
 * variantId, same pick, no re-rolls. Without one (flag off) this is the
 * legacy Math.random path, byte-identical. All penalty/blacklist/freshness
 * machinery upstream of the tie-break is untouched. */
function pickTieBreak<T>(items: T[], seedKey: string | undefined, label: string): T {
  if (seedKey) {
    return items[seededIndex(`${seedKey}:${label}`, items.length)];
  }
  return randomItem(items);
}

function backgroundSourceId(backgroundId: string): string {
  return /^background-\d{3}-\d{3}$/.test(backgroundId)
    ? backgroundId.slice(0, "background-000".length)
    : backgroundId;
}

function recentClipIds(params: {
  companyId: CompanyId;
  recentUsage?: CreativeUsageRecord[];
}): Set<string> {
  return new Set(
    (params.recentUsage ?? [])
      .filter((item) => item.companyId === params.companyId)
      .slice(-80)
      .flatMap((item) => item.backgroundClipIds ?? (item.backgroundId ? [item.backgroundId] : [])),
  );
}

function usableWindow(background: BackgroundVideo): {
  usableStartSec: number;
  usableEndSec: number;
  usableDurationSec: number;
} {
  const usableStartSec = background.usableStartSec ?? 0;
  const usableEndSec = background.usableEndSec ?? background.durationSec;
  return {
    usableStartSec,
    usableEndSec,
    usableDurationSec: usableEndSec - usableStartSec,
  };
}

function isEligibleBackground(background: BackgroundVideo): boolean {
  if (hasThirdPersonHuman(background.id)) {
    return false;
  }
  const { usableStartSec, usableEndSec, usableDurationSec } = usableWindow(background);

  if (usableStartSec >= usableEndSec) {
    console.warn(
      `Skipping background ${background.id}: usableStartSec (${usableStartSec}) must be less than usableEndSec (${usableEndSec}).`,
    );
    return false;
  }

  return usableDurationSec > 0;
}

function toSelectedBackgroundClip(background: BackgroundVideo): SelectedBackgroundClip {
  const { usableStartSec, usableDurationSec } = usableWindow(background);
  return {
    id: background.id,
    path: background.path,
    startSec: usableStartSec,
    durationSec: usableDurationSec,
  };
}

function buildBackgroundClipSequence(params: {
  eligibleBackgrounds: BackgroundVideo[];
  firstBackground: BackgroundVideo;
  requiredSec: number;
  recentClipIds?: Set<string>;
  /** Seeded tie-break key (see pickTieBreak); undefined = legacy random. */
  diversifySeedKey?: string;
}): SelectedBackgroundClip[] {
  const clips = [toSelectedBackgroundClip(params.firstBackground)];
  let totalDurationSec = clips[0].durationSec;
  const usedIds = new Set([params.firstBackground.id]);
  const usedSourceIds = new Set([backgroundSourceId(params.firstBackground.id)]);

  while (totalDurationSec < params.requiredSec && params.eligibleBackgrounds.length > 0) {
    const previousSourceId = backgroundSourceId(clips[clips.length - 1]?.id ?? "");
    const candidates = params.eligibleBackgrounds.filter((background) => !usedIds.has(background.id));
    const freshDifferentSource = candidates.filter(
      (background) =>
        !params.recentClipIds?.has(background.id) &&
        !usedSourceIds.has(backgroundSourceId(background.id)),
    );
    const fresh = candidates.filter((background) => !params.recentClipIds?.has(background.id));
    const differentSource = candidates.filter(
      (background) => backgroundSourceId(background.id) !== previousSourceId,
    );
    const nonRepeating = params.eligibleBackgrounds.filter(
      (background) => background.id !== clips[clips.length - 1]?.id,
    );
    const pool =
      freshDifferentSource.length > 0 ? freshDifferentSource
        : fresh.length > 0 ? fresh
          : differentSource.length > 0 ? differentSource
            : candidates.length > 0 ? candidates
              : nonRepeating.length > 0 ? nonRepeating
                : params.eligibleBackgrounds;

    if (pool.length === 0) {
      break;
    }

    const background = pickTieBreak(pool, params.diversifySeedKey, `clip-${clips.length}`);
    const clip = toSelectedBackgroundClip(background);
    clips.push(clip);
    totalDurationSec += clip.durationSec;
    usedIds.add(background.id);
    usedSourceIds.add(backgroundSourceId(background.id));
  }

  return clips;
}

function toSelectedBackgroundVideo(clips: SelectedBackgroundClip[]): SelectedBackgroundVideo {
  const firstClip = clips[0];
  return {
    id: firstClip.id,
    path: firstClip.path,
    startSec: firstClip.startSec,
    durationSec: firstClip.durationSec,
    clips,
  };
}

/** Background id prefixes by human series name (see backgroundVideos.local.ts
 * section comments). Raw numeric prefixes are also accepted. */
const SERIES_PREFIX_BY_NAME: Record<string, string[]> = {
  fortnite: ["215"],
  // 208/209/211/213 are physically GTA/Forza vehicle footage in this pool.
  gta: ["208", "209", "211", "213", "216"],
  // 201-204 are the real first-person Minecraft parkour clips.
  minecraft: ["201", "202", "203", "204", "212", "214", "217"],
  roblox: ["218"],
  // 205-207 are Steep (third-person humans) — BLOCKED by hasThirdPersonHuman.
  steep: ["205", "206", "207", "219"],
  subway: ["210", "220"],
};

function matchesPreferredSeries(backgroundId: string, preferred: string[]): boolean {
  for (const name of preferred) {
    const prefixes = SERIES_PREFIX_BY_NAME[name.toLowerCase()] ?? (/^\d{3}$/.test(name) ? [name] : []);
    if (prefixes.some((prefix) => backgroundId.startsWith(`background-${prefix}-`))) {
      return true;
    }
  }
  return false;
}

export function selectRandomBackgroundVideo(params: {
  companyId: CompanyId;
  fps: number;
  segments: FrameSegment[];
  profileSlot?: number;
  recentUsage?: CreativeUsageRecord[];
  /** Playbook backgroundSeries preference; soft filter (full pool when no match). */
  preferredSeries?: string[];
  /** PARKOURFORGE_DIVERSIFY_OPENING: variantId, passed by the caller only
   * when the flag is on. Seeds the two tie-breaks that were Math.random. */
  diversifySeedKey?: string;
}): SelectedBackgroundVideo | null {
  const allBackgrounds = backgroundPool();
  if (allBackgrounds.length === 0) {
    return null;
  }

  const compositionDurationFrames = getCompositionDurationFrames(params.segments);
  const requiredSec =
    compositionDurationFrames / params.fps + BACKGROUND_SAFETY_MARGIN_SEC;

  const companyBackgrounds = allBackgrounds.filter((background) => {
    if (!background.companies) {
      return true;
    }

    if (background.companies.length === 0) {
      console.warn(
        `Skipping background ${background.id}: companies is empty, so it is excluded from every company.`,
      );
      return false;
    }

    return background.companies.includes(params.companyId);
  });

  let eligibleBackgrounds = companyBackgrounds.filter((background) =>
    isEligibleBackground(background),
  );
  if (params.preferredSeries?.length) {
    const preferred = eligibleBackgrounds.filter((background) =>
      matchesPreferredSeries(background.id, params.preferredSeries!),
    );
    if (preferred.length > 0) {
      eligibleBackgrounds = preferred;
    }
  }
  const recentlyUsedClipIds = recentClipIds({
    companyId: params.companyId,
    recentUsage: params.recentUsage,
  });

  if (eligibleBackgrounds.length === 0) {
    console.warn(
      `No background eligible for ${params.companyId} at ${requiredSec.toFixed(1)}s; falling back.`,
    );
    return null;
  }

  const sampled = eligibleBackgrounds.map((background) => {
    const startSec = usableWindow(background).usableStartSec;
    const penalty =
      typeof params.profileSlot === "number"
        ? backgroundPenalty({
            companyId: params.companyId,
            profileSlot: params.profileSlot,
            background,
            startSec,
            recentUsage: params.recentUsage,
          })
        : 0;
    return { background, startSec, penalty };
  });

  const lowestPenalty = Math.min(...sampled.map((item) => item.penalty));
  const bestCandidates = sampled.filter((item) => item.penalty === lowestPenalty);
  const { background, penalty } = pickTieBreak(
    bestCandidates,
    params.diversifySeedKey,
    "first-background",
  );
  const clips = buildBackgroundClipSequence({
    eligibleBackgrounds,
    firstBackground: background,
    requiredSec,
    recentClipIds: recentlyUsedClipIds,
    diversifySeedKey: params.diversifySeedKey,
  });
  const clipDurationSec = clips.reduce((sum, clip) => sum + clip.durationSec, 0);

  console.info(
    `Background combo pick: ${clips.length} clips total=${clipDurationSec.toFixed(1)}s penalty=${penalty} eligible=${eligibleBackgrounds.length}/${allBackgrounds.length} company=${params.companyId}`,
  );

  return toSelectedBackgroundVideo(clips);
}

export function selectStandardBackgroundVideo(params: {
  companyId: CompanyId;
  fps: number;
  segments: FrameSegment[];
}): SelectedBackgroundVideo | null {
  const allBackgrounds = backgroundPool();
  if (allBackgrounds.length === 0) {
    return null;
  }

  const compositionDurationFrames = getCompositionDurationFrames(params.segments);
  const requiredSec =
    compositionDurationFrames / params.fps + BACKGROUND_SAFETY_MARGIN_SEC;

  const eligibleBackgrounds = allBackgrounds
    .filter((background) => {
      if (!background.companies) {
        return true;
      }
      return background.companies.includes(params.companyId);
    })
    .filter((background) => isEligibleBackground(background));

  if (eligibleBackgrounds.length === 0) {
    console.warn(
      `No standard background eligible for ${params.companyId} at ${requiredSec.toFixed(1)}s; falling back.`,
    );
    return null;
  }

  const background = randomItem(eligibleBackgrounds);
  const clips = buildBackgroundClipSequence({
    eligibleBackgrounds,
    firstBackground: background,
    requiredSec,
  });
  const clipDurationSec = clips.reduce((sum, clip) => sum + clip.durationSec, 0);

  console.info(
    `Standard background combo pick: ${clips.length} clips total=${clipDurationSec.toFixed(1)}s eligible=${eligibleBackgrounds.length}/${allBackgrounds.length} company=${params.companyId}`,
  );

  return toSelectedBackgroundVideo(clips);
}
