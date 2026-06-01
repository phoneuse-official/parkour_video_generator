import type { CompanyId } from "@/config/brand";
import { LOCAL_BACKGROUND_VIDEOS } from "@/config/backgroundVideos.local";
import { BACKGROUND_VIDEO_OVERRIDES } from "@/config/backgroundVideos.manual";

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

export const BACKGROUND_VIDEOS: BackgroundVideo[] = LOCAL_BACKGROUND_VIDEOS.map(
  (background) => ({
    ...background,
    ...BACKGROUND_VIDEO_OVERRIDES[background.id],
  }),
);
