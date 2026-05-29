import "server-only";

import { BACKGROUND_VIDEOS } from "@/config/backgroundVideos";
import type { CompanyId } from "@/config/brand";
import {
  backgroundPenalty,
  type CreativeUsageRecord,
} from "@/lib/creativeDiversity";
import { getCompositionDurationFrames } from "@/lib/compositionTiming";
import type { FrameSegment, SelectedBackgroundVideo } from "@/lib/types";

const BACKGROUND_SAFETY_MARGIN_SEC = 1;

function randomItem<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

export function selectRandomBackgroundVideo(params: {
  companyId: CompanyId;
  fps: number;
  segments: FrameSegment[];
  profileSlot?: number;
  recentUsage?: CreativeUsageRecord[];
}): SelectedBackgroundVideo | null {
  if (BACKGROUND_VIDEOS.length === 0) {
    return null;
  }

  const compositionDurationFrames = getCompositionDurationFrames(params.segments);
  const requiredSec =
    compositionDurationFrames / params.fps + BACKGROUND_SAFETY_MARGIN_SEC;

  const companyBackgrounds = BACKGROUND_VIDEOS.filter((background) => {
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

  const eligibleBackgrounds = companyBackgrounds.filter((background) => {
    const usableStartSec = background.usableStartSec ?? 0;
    const usableEndSec = background.usableEndSec ?? background.durationSec;

    if (usableStartSec >= usableEndSec) {
      console.warn(
        `Skipping background ${background.id}: usableStartSec (${usableStartSec}) must be less than usableEndSec (${usableEndSec}).`,
      );
      return false;
    }

    return usableEndSec - usableStartSec >= requiredSec;
  });

  if (eligibleBackgrounds.length === 0) {
    console.warn(
      `No background eligible for ${params.companyId} at ${requiredSec.toFixed(1)}s; falling back.`,
    );
    return null;
  }

  const sampled = eligibleBackgrounds.map((background) => {
    const usableStartSec = background.usableStartSec ?? 0;
    const usableEndSec = background.usableEndSec ?? background.durationSec;
    const maxStartSec = usableEndSec - requiredSec;
    const startSec =
      usableStartSec + Math.random() * Math.max(0, maxStartSec - usableStartSec);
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
  const { background, startSec, penalty } = randomItem(bestCandidates);

  console.info(
    `Background pick: ${background.id} startSec=${startSec.toFixed(1)} penalty=${penalty} eligible=${eligibleBackgrounds.length}/${BACKGROUND_VIDEOS.length} company=${params.companyId}`,
  );

  return {
    id: background.id,
    path: background.path,
    startSec,
  };
}

export function selectStandardBackgroundVideo(params: {
  companyId: CompanyId;
  fps: number;
  segments: FrameSegment[];
}): SelectedBackgroundVideo | null {
  if (BACKGROUND_VIDEOS.length === 0) {
    return null;
  }

  const compositionDurationFrames = getCompositionDurationFrames(params.segments);
  const requiredSec =
    compositionDurationFrames / params.fps + BACKGROUND_SAFETY_MARGIN_SEC;

  const eligibleBackgrounds = BACKGROUND_VIDEOS
    .filter((background) => {
      if (!background.companies) {
        return true;
      }
      return background.companies.includes(params.companyId);
    })
    .filter((background) => {
      const usableStartSec = background.usableStartSec ?? 0;
      const usableEndSec = background.usableEndSec ?? background.durationSec;
      return usableStartSec < usableEndSec && usableEndSec - usableStartSec >= requiredSec;
    });

  if (eligibleBackgrounds.length === 0) {
    console.warn(
      `No standard background eligible for ${params.companyId} at ${requiredSec.toFixed(1)}s; falling back.`,
    );
    return null;
  }

  const background = randomItem(eligibleBackgrounds);

  const usableStartSec = background.usableStartSec ?? 0;
  const usableEndSec = background.usableEndSec ?? background.durationSec;
  const maxStartSec = usableEndSec - requiredSec;
  const startSec =
    usableStartSec + Math.random() * Math.max(0, maxStartSec - usableStartSec);

  console.info(
    `Standard background pick: ${background.id} startSec=${startSec.toFixed(1)} eligible=${eligibleBackgrounds.length}/${BACKGROUND_VIDEOS.length} company=${params.companyId}`,
  );

  return {
    id: background.id,
    path: background.path,
    startSec,
  };
}
