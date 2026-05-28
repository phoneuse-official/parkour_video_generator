import type { CompanyId } from "@/config/brand";
import { GENERATED_BACKGROUND_VIDEOS } from "@/config/backgroundVideos.generated";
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

export const BACKGROUND_VIDEOS: BackgroundVideo[] = GENERATED_BACKGROUND_VIDEOS.map(
  (background) => ({
    ...background,
    ...BACKGROUND_VIDEO_OVERRIDES[background.id],
  }),
);

export const BACKGROUND_BUCKET = "Parkour_background_videos";

export function getBackgroundPublicUrl(path: string): string | null {
  const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  if (!projectUrl) {
    return null;
  }

  const encodedPath = path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");

  return `${projectUrl}/storage/v1/object/public/${BACKGROUND_BUCKET}/${encodedPath}`;
}
