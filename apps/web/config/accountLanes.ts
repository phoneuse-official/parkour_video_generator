import {
  ACTIVE_PRODUCTION_COMPANY_CONFIGS,
  type CompanyId,
} from "@/config/brand";
import type { PublishingPlatform } from "@/lib/iphonePublishing";

export type AccountLane = {
  companyId: CompanyId;
  phoneSlot: number;
  platform: PublishingPlatform;
  laneId: string;
};

export type DailyGrowthAssignment = AccountLane & {
  sequence: number;
};

export const DEFAULT_PHONE_SLOTS_PER_COMPANY = 60;
export const DEFAULT_DAILY_GROWTH_VIDEO_TARGET = 210;
export const GROWTH_PUBLISHING_PLATFORMS: PublishingPlatform[] = [
  "tiktok",
  "instagram",
  "youtube",
];

export function buildAccountLanes(options: {
  companyIds?: CompanyId[];
  phoneSlotsPerCompany?: number;
  platforms?: PublishingPlatform[];
} = {}): AccountLane[] {
  const companyIds =
    options.companyIds ?? ACTIVE_PRODUCTION_COMPANY_CONFIGS.map((company) => company.id);
  const phoneSlotsPerCompany = Math.max(
    1,
    Math.floor(options.phoneSlotsPerCompany ?? DEFAULT_PHONE_SLOTS_PER_COMPANY),
  );
  const platforms = options.platforms ?? GROWTH_PUBLISHING_PLATFORMS;

  return companyIds.flatMap((companyId) =>
    Array.from({ length: phoneSlotsPerCompany }, (_, index) => index + 1).flatMap((phoneSlot) =>
      platforms.map((platform) => ({
        companyId,
        phoneSlot,
        platform,
        laneId: `${companyId}:phone-${String(phoneSlot).padStart(2, "0")}:${platform}`,
      })),
    ),
  );
}

export function buildDailyGrowthAssignments(options: {
  targetVideos?: number;
  companyIds?: CompanyId[];
  phoneSlotsPerCompany?: number;
  platforms?: PublishingPlatform[];
} = {}): DailyGrowthAssignment[] {
  const targetVideos = Math.max(
    1,
    Math.floor(options.targetVideos ?? DEFAULT_DAILY_GROWTH_VIDEO_TARGET),
  );
  const lanes = buildAccountLanes(options);
  return Array.from({ length: targetVideos }, (_, index) => ({
    ...lanes[index % lanes.length],
    sequence: index + 1,
  }));
}
