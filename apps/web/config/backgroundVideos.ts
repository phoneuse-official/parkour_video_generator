import type { CompanyId } from "@/config/brand";
import { BACKGROUND_VIDEO_OVERRIDES } from "@/config/backgroundVideos.manual";
import { resolveConfiguredBackgroundVideos } from "@/config/backgroundVideos.supabase";

export type GeneratedBackgroundVideo = {
  id: string;
  path: string;
  durationSec: number;
};

export type BackgroundVideoOverride = {
  usableStartSec?: number;
  usableEndSec?: number;
  companies?: CompanyId[];
  tags?: string[];
};

export type BackgroundVideo = GeneratedBackgroundVideo & BackgroundVideoOverride;

export const BACKGROUND_VIDEOS: BackgroundVideo[] = resolveConfiguredBackgroundVideos().map(
  (background) => ({
    ...background,
    ...BACKGROUND_VIDEO_OVERRIDES[background.id],
  }),
);
