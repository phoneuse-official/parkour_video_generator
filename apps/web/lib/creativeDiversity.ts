import "server-only";

import { createHash } from "node:crypto";

import { BACKGROUND_VIDEOS } from "@/config/backgroundVideos";
import type { CompanyId } from "@/config/brand";
import {
  STEWIE_ASSET_VARIANT_IDS,
  stewieAssetFileForVariantId,
} from "@/config/characterAssetVariants";
import type {
  CaptionAnimationId,
  BrollStyleId,
  CaptionPaletteId,
  CaptionPresetId,
  CharacterPresetId,
  CreativeVisualStyle,
  MotionPresetId,
  VoiceVariationId,
  SelectedBackgroundVideo,
} from "@/lib/types";

export const PROFILE_SLOT_COUNT = 12;
const BACKGROUND_RECENT_HARD_AVOID = 8;
const FINGERPRINT_RECENT_HARD_AVOID = 20;
const BROLL_STYLE_RECENT_HARD_AVOID = 3;
const BACKGROUND_START_BUCKET_SEC = 10;

const CAPTION_PRESETS: CaptionPresetId[] = [
  "bottom-center",
  "top-center",
  "lower-left",
  "lower-right",
  "speaker-split",
  "broll-aware",
];

const CHARACTER_PRESETS: CharacterPresetId[] = [
  "peter-left-stewie-right",
  "peter-right-stewie-left",
  "active-side-large",
];

const CAPTION_PALETTES: CaptionPaletteId[] = [
  "classic-yellow",
  "mint-white",
  "sky-gold",
  "pink-lemon",
  "red-white",
];

const CAPTION_ANIMATIONS: CaptionAnimationId[] = [
  "pop",
  "rise",
  "slide",
  "drift",
];

const VOICE_VARIATIONS: VoiceVariationId[] = [
  "natural",
  "slightly-bright",
  "bright",
  "slightly-deep",
  "deep",
];

const BROLL_STYLES: BrollStyleId[] = [
  "editorial-real",
  "familyguy-cartoon",
  "meme-reaction",
  "data-heavy",
  "mixed-fast",
];

const MOTION_PRESETS: MotionPresetId[] = [
  "subtle-zoom",
  "pop-shake",
  "slide-snap",
  "float-bob",
];

type RecentCreativeUsage = {
  companyId: CompanyId;
  profileSlot: number;
  captionAnimation?: CaptionAnimationId;
  voiceVariation?: VoiceVariationId;
  backgroundId?: string | null;
  backgroundStartBucket?: number | null;
  backgroundTags?: string[];
  backgroundClipIds?: string[];
  brollStyle?: BrollStyleId;
  creativeFingerprint?: string;
  createdAt?: string;
};

export type CreativeUsageRecord = RecentCreativeUsage & {
  variantId: string;
};

export type CreativeBackgroundCandidate = {
  id: string;
  path: string;
  durationSec: number;
  usableStartSec?: number;
  usableEndSec?: number;
  tags?: string[];
  companies?: CompanyId[];
};

function stableHash(input: string): number {
  const hex = createHash("sha1").update(input).digest("hex").slice(0, 8);
  return Number.parseInt(hex, 16);
}

function stablePick<T>(items: readonly T[], seed: string, offset = 0): T {
  return items[(stableHash(`${seed}:${offset}`) + offset) % items.length];
}

function profileSlotForSeed(seed: string): number {
  return stableHash(seed) % PROFILE_SLOT_COUNT;
}

function slotSeed(companyId: CompanyId, profileSlot: number): string {
  return `${companyId}:profile:${profileSlot}`;
}

function recentForProfile(
  recentUsage: CreativeUsageRecord[],
  companyId: CompanyId,
  profileSlot: number,
): CreativeUsageRecord[] {
  return recentUsage
    .filter((item) => item.companyId === companyId && item.profileSlot === profileSlot)
    .slice(-50);
}

function recentForCompany(
  recentUsage: CreativeUsageRecord[],
  companyId: CompanyId,
): CreativeUsageRecord[] {
  return recentUsage.filter((item) => item.companyId === companyId).slice(-80);
}

function chooseBrollStyle(
  companyId: CompanyId,
  profileSlot: number,
  variantId: string,
  recentUsage: CreativeUsageRecord[],
): BrollStyleId {
  const profileRecent = recentForProfile(recentUsage, companyId, profileSlot);
  const recentlyUsed = new Set(
    profileRecent
      .slice(-BROLL_STYLE_RECENT_HARD_AVOID)
      .map((item) => item.brollStyle)
      .filter(Boolean),
  );
  const seed = `${companyId}:${profileSlot}:${variantId}:broll-style`;
  for (let offset = 0; offset < BROLL_STYLES.length; offset++) {
    const picked = stablePick(BROLL_STYLES, seed, offset);
    if (!recentlyUsed.has(picked)) {
      return picked;
    }
  }
  return stablePick(BROLL_STYLES, seed);
}

export function createCreativeProfile(params: {
  companyId: CompanyId;
  variantId: string;
  platform?: string | null;
  accountId?: string | null;
  recentUsage?: CreativeUsageRecord[];
}): Omit<
  CreativeVisualStyle,
  | "backgroundId"
  | "backgroundStartBucket"
  | "backgroundTags"
  | "backgroundClipIds"
  | "creativeFingerprint"
  | "duplicateRisk"
  | "creativeDiversityScore"
> {
  const profileSeed = [
    params.companyId,
    params.accountId ?? params.platform ?? "default",
    params.variantId,
  ].join(":");
  const profileSlot = profileSlotForSeed(profileSeed);
  const stableProfileSeed = slotSeed(params.companyId, profileSlot);
  const captionSeed = `${profileSeed}:caption`;
  const stewieAssetVariant = stablePick(STEWIE_ASSET_VARIANT_IDS, `${profileSeed}:stewie-asset`, 7);
  return {
    profileSlot,
    captionPreset: stablePick(CAPTION_PRESETS, `${captionSeed}:preset`, 1),
    // Branded companies keep a fixed stage: Peter always front-left (big),
    // Stewie right — operator wants the brand's Peter recognizable, not
    // randomly mirrored to the right or shrunk by the active-side preset.
    characterPreset: params.companyId === "dapital" || params.companyId === "cluely"
      ? "peter-left-stewie-right"
      : stablePick(CHARACTER_PRESETS, stableProfileSeed, 2),
    stewieAssetVariant,
    stewieAssetFile: stewieAssetFileForVariantId(stewieAssetVariant),
    captionPalette: stablePick(CAPTION_PALETTES, `${captionSeed}:palette`, 3),
    captionAnimation: stablePick(CAPTION_ANIMATIONS, `${captionSeed}:animation`, 5),
    voiceVariation: stablePick(VOICE_VARIATIONS, `${profileSeed}:voice`, 6),
    brollStyle: chooseBrollStyle(
      params.companyId,
      profileSlot,
      params.variantId,
      params.recentUsage ?? [],
    ),
    motionPreset: stablePick(MOTION_PRESETS, `${stableProfileSeed}:${params.variantId}`, 4),
  };
}

export function createCreativeFingerprint(params: {
  companyId: CompanyId;
  visualStyle: Omit<CreativeVisualStyle, "creativeFingerprint" | "duplicateRisk" | "creativeDiversityScore">;
}): string {
  const parts = [
    params.companyId,
    params.visualStyle.profileSlot,
    params.visualStyle.captionPreset,
    params.visualStyle.characterPreset,
    params.visualStyle.stewieAssetVariant,
    params.visualStyle.stewieAssetFile ?? "stewie.png",
    params.visualStyle.captionPalette,
    params.visualStyle.captionAnimation,
    params.visualStyle.voiceVariation,
    params.visualStyle.brollStyle,
    params.visualStyle.motionPreset,
    params.visualStyle.backgroundId ?? "none",
    params.visualStyle.backgroundStartBucket ?? "none",
    params.visualStyle.backgroundClipIds?.join(",") ?? "none",
  ];
  return createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 12);
}

export function backgroundStartBucket(startSec: number): number {
  return Math.max(0, Math.floor(startSec / BACKGROUND_START_BUCKET_SEC));
}

function backgroundTags(backgroundId: string): string[] {
  return BACKGROUND_VIDEOS.find((item) => item.id === backgroundId)?.tags ?? [];
}

export function duplicateRiskForStyle(params: {
  companyId: CompanyId;
  profileSlot: number;
  backgroundId?: string | null;
  backgroundStartBucket?: number | null;
  backgroundTags?: string[];
  backgroundClipIds?: string[];
  brollStyle?: BrollStyleId;
  creativeFingerprint?: string;
  recentUsage?: CreativeUsageRecord[];
}): NonNullable<CreativeVisualStyle["duplicateRisk"]> {
  const recentUsage = params.recentUsage ?? [];
  const profileRecent = recentForProfile(recentUsage, params.companyId, params.profileSlot);
  const companyRecent = recentForCompany(recentUsage, params.companyId);
  const reasons: string[] = [];

  if (
    params.backgroundId &&
    profileRecent.slice(-BACKGROUND_RECENT_HARD_AVOID).some((item) => item.backgroundId === params.backgroundId)
  ) {
    reasons.push(`background ${params.backgroundId} repeated in last ${BACKGROUND_RECENT_HARD_AVOID} profile videos`);
  }

  const currentClipIds = params.backgroundClipIds ?? [];
  if (
    currentClipIds.length > 0 &&
    profileRecent.slice(-BACKGROUND_RECENT_HARD_AVOID).some((item) =>
      (item.backgroundClipIds ?? []).some((clipId) => currentClipIds.includes(clipId)),
    )
  ) {
    reasons.push("background clip repeated in recent profile videos");
  }

  if (
    params.backgroundId &&
    typeof params.backgroundStartBucket === "number" &&
    profileRecent
      .slice(-FINGERPRINT_RECENT_HARD_AVOID)
      .some(
        (item) =>
          item.backgroundId === params.backgroundId &&
          item.backgroundStartBucket === params.backgroundStartBucket,
      )
  ) {
    reasons.push(`background start bucket ${params.backgroundStartBucket} repeated`);
  }

  if (
    params.creativeFingerprint &&
    companyRecent
      .slice(-FINGERPRINT_RECENT_HARD_AVOID)
      .some((item) => item.creativeFingerprint === params.creativeFingerprint)
  ) {
    reasons.push("creative fingerprint repeated in recent company history");
  }

  if (
    params.brollStyle &&
    profileRecent
      .slice(-BROLL_STYLE_RECENT_HARD_AVOID)
      .every((item) => item.brollStyle === params.brollStyle)
  ) {
    reasons.push(`B-roll style ${params.brollStyle} repeated too often`);
  }

  const currentTags = params.backgroundTags ?? [];
  if (
    currentTags.length > 0 &&
    profileRecent.slice(-FINGERPRINT_RECENT_HARD_AVOID).filter((item) =>
      (item.backgroundTags ?? []).some((tag) => currentTags.includes(tag)),
    ).length >= 8
  ) {
    reasons.push(`background tag cluster repeated: ${currentTags.slice(0, 2).join(", ")}`);
  }

  const level = reasons.length >= 2 ? "high" : reasons.length === 1 ? "medium" : "low";
  return { level, reasons };
}

export function creativeDiversityScore(risk: NonNullable<CreativeVisualStyle["duplicateRisk"]>): number {
  if (risk.level === "high") return 45;
  if (risk.level === "medium") return 72;
  return 92;
}

export function attachBackgroundToStyle(params: {
  companyId: CompanyId;
  visualStyle: ReturnType<typeof createCreativeProfile>;
  background: SelectedBackgroundVideo | null;
  recentUsage?: CreativeUsageRecord[];
}): CreativeVisualStyle {
  const backgroundId = params.background?.id ?? null;
  const backgroundStart = params.background ? backgroundStartBucket(params.background.startSec) : null;
  const clipIds = params.background?.clips?.map((clip) => clip.id) ?? (backgroundId ? [backgroundId] : []);
  const tags = backgroundId ? backgroundTags(backgroundId) : [];
  const base = {
    ...params.visualStyle,
    backgroundId,
    backgroundStartBucket: backgroundStart,
    backgroundTags: tags,
    backgroundClipIds: clipIds,
  };
  const creativeFingerprint = createCreativeFingerprint({
    companyId: params.companyId,
    visualStyle: base,
  });
  const duplicateRisk = duplicateRiskForStyle({
    companyId: params.companyId,
    profileSlot: base.profileSlot,
    backgroundId,
    backgroundStartBucket: backgroundStart,
    backgroundTags: tags,
    backgroundClipIds: clipIds,
    brollStyle: base.brollStyle,
    creativeFingerprint,
    recentUsage: params.recentUsage,
  });
  return {
    ...base,
    creativeFingerprint,
    duplicateRisk,
    creativeDiversityScore: creativeDiversityScore(duplicateRisk),
  };
}

export function backgroundPenalty(params: {
  companyId: CompanyId;
  profileSlot: number;
  background: CreativeBackgroundCandidate;
  startSec: number;
  recentUsage?: CreativeUsageRecord[];
}): number {
  const recentUsage = params.recentUsage ?? [];
  const profileRecent = recentForProfile(recentUsage, params.companyId, params.profileSlot);
  const companyRecent = recentForCompany(recentUsage, params.companyId);
  const startBucket = backgroundStartBucket(params.startSec);
  let penalty = 0;
  const lastEight = profileRecent.slice(-BACKGROUND_RECENT_HARD_AVOID);
  const candidateRecentlyUsedByProfile = lastEight.some(
    (item) =>
      item.backgroundId === params.background.id ||
      (item.backgroundClipIds ?? []).includes(params.background.id),
  );
  const candidateRecentlyUsedByCompany = companyRecent
    .slice(-FINGERPRINT_RECENT_HARD_AVOID)
    .some(
      (item) =>
        item.backgroundId === params.background.id ||
        (item.backgroundClipIds ?? []).includes(params.background.id),
    );
  if (candidateRecentlyUsedByProfile) {
    penalty += 1000;
  }
  if (candidateRecentlyUsedByCompany) {
    penalty += 200;
  }
  if (
    profileRecent
      .slice(-FINGERPRINT_RECENT_HARD_AVOID)
      .some(
        (item) =>
          item.backgroundId === params.background.id &&
          item.backgroundStartBucket === startBucket,
      )
  ) {
    penalty += 300;
  }
  const tags = params.background.tags ?? [];
  if (tags.length > 0) {
    const tagRepeats = profileRecent
      .slice(-FINGERPRINT_RECENT_HARD_AVOID)
      .filter((item) => (item.backgroundTags ?? []).some((tag) => tags.includes(tag))).length;
    penalty += tagRepeats * 25;
  }
  return penalty;
}
