import { LOCAL_BACKGROUND_VIDEOS } from "@/config/backgroundVideos.local";
import type { GeneratedBackgroundVideo } from "@/config/backgroundVideos";

export const DEFAULT_SUPABASE_BACKGROUND_BUCKET = "minecraft_parkour_backgrounds";

const SUPABASE_BACKGROUND_OBJECTS: GeneratedBackgroundVideo[] = [
  { id: "background-201", path: "backgrounds/background-201.mp4", durationSec: 120 },
  { id: "background-202", path: "backgrounds/background-202.mp4", durationSec: 120 },
  { id: "background-203", path: "backgrounds/background-203.mp4", durationSec: 120 },
  { id: "background-204", path: "backgrounds/background-204.mp4", durationSec: 120 },
  { id: "minecraft-background-002", path: "minecraft/background-002.mp4", durationSec: 702.613 },
  { id: "minecraft-background-003", path: "minecraft/background-003.mp4", durationSec: 639.849 },
  { id: "minecraft-background-004", path: "minecraft/background-004.mp4", durationSec: 751.119 },
  { id: "minecraft-background-005", path: "minecraft/background-005.mp4", durationSec: 660.306 },
  { id: "minecraft-background-006", path: "minecraft/background-006.mp4", durationSec: 500.808 },
  { id: "minecraft-background-007", path: "minecraft/background-007.mp4", durationSec: 702.38 },
  { id: "minecraft-background-008", path: "minecraft/background-008.mp4", durationSec: 248.384 },
  { id: "minecraft-background-009", path: "minecraft/background-009.mp4", durationSec: 940.712 },
  { id: "minecraft-background-010", path: "minecraft/background-010.mp4", durationSec: 1200.242 },
  { id: "minecraft-background-011", path: "minecraft/background-011.mp4", durationSec: 1200.218 },
  { id: "minecraft-background-012", path: "minecraft/background-012.mp4", durationSec: 838.381 },
  { id: "minecraft-background-013", path: "minecraft/background-013.mp4", durationSec: 965.487 },
  { id: "minecraft-background-014", path: "minecraft/background-014.mp4", durationSec: 301.256 },
  { id: "minecraft-background-015", path: "minecraft/background-015.mp4", durationSec: 302.997 },
  { id: "minecraft-background-016", path: "minecraft/background-016.mp4", durationSec: 300.536 },
  { id: "minecraft-background-017", path: "minecraft/background-017.mp4", durationSec: 300.559 },
  { id: "minecraft-background-018", path: "minecraft/background-018.mp4", durationSec: 300.489 },
  { id: "minecraft-background-019", path: "minecraft/background-019.mp4", durationSec: 301.023 },
  { id: "minecraft-background-020", path: "minecraft/background-020.mp4", durationSec: 300.141 },
  { id: "minecraft-background-021", path: "minecraft/background-021.mp4", durationSec: 302.765 },
  {
    id: "minecraft-cobalt-tiktok-rephyr2000-mute",
    path: "minecraft/Cobalt TikTok Rephyr2000 Mute.mp4",
    durationSec: 277.333,
  },
  {
    id: "minecraft-majeey-tiktok-video",
    path: "minecraft/Majeey TikTok Video.mp4",
    durationSec: 133.767,
  },
  {
    id: "minecraft-rephyr-2000-tiktok-mute",
    path: "minecraft/Rephyr 2000 TikTok Mute.mp4",
    durationSec: 1328.867,
  },
  {
    id: "minecraft-rephyr2000-tiktok-mute",
    path: "minecraft/Rephyr2000 TikTok Mute.mp4",
    durationSec: 277.333,
  },
  {
    id: "minecraft-tiktok-game-clips-mute-1",
    path: "minecraft/TikTok Game Clips Mute (1).mp4",
    durationSec: 76.933,
  },
  {
    id: "minecraft-tiktok-game-clips-mute-2",
    path: "minecraft/TikTok Game Clips Mute (2).mp4",
    durationSec: 165.767,
  },
  {
    id: "minecraft-tiktok-game-clips-mute",
    path: "minecraft/TikTok Game Clips Mute.mp4",
    durationSec: 76.933,
  },
  {
    id: "minecraft-tiktok-governare-no-copyright-1",
    path: "minecraft/TikTok Governare No Copyright (1).mp4",
    durationSec: 81.733,
  },
  {
    id: "minecraft-tiktok-governare-no-copyright",
    path: "minecraft/TikTok Governare No Copyright.mp4",
    durationSec: 82.033,
  },
  {
    id: "minecraft-tiktok-no-copyright-gameplay-2-mute",
    path: "minecraft/TikTok No Copyright Gameplay 2 Mute.mp4",
    durationSec: 351.533,
  },
  {
    id: "minecraft-tiktok-open-use-studio-mute",
    path: "minecraft/TikTok Open Use Studio Mute.mp4",
    durationSec: 127.233,
  },
  {
    id: "minecraft-tiktok-ronphe-mute",
    path: "minecraft/TikTok Ronphe Mute.mp4",
    durationSec: 19.967,
  },
  {
    id: "minecraft-tiktok-toms-non-copyright-mute-1",
    path: "minecraft/TikTok Tom's Non-Copyright Mute (1).mp4",
    durationSec: 62.333,
  },
  {
    id: "minecraft-tiktok-toms-non-copyright-mute",
    path: "minecraft/TikTok Tom's Non-Copyright Mute.mp4",
    durationSec: 62.333,
  },
  {
    id: "minecraft-tiktok-video-from-cobalt",
    path: "minecraft/TikTok Video from Cobalt.mp4",
    durationSec: 19.967,
  },
  {
    id: "minecraft-tiktok-video-mute",
    path: "minecraft/TikTok Video Mute.mp4",
    durationSec: 99.8,
  },
  { id: "minecraft-vibeloopzz-mute", path: "minecraft/Vibeloopzz Mute.mp4", durationSec: 79.9 },
];

type SupabaseBackgroundEnv = Record<string, string | undefined> & {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_BACKGROUND_BUCKET?: string;
};

function encodeStoragePath(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

export function getSupabaseBackgroundPublicUrl(
  objectPath: string,
  env: SupabaseBackgroundEnv = process.env,
): string | null {
  const projectUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  if (!projectUrl) {
    return null;
  }

  const bucket = env.SUPABASE_BACKGROUND_BUCKET?.trim() || DEFAULT_SUPABASE_BACKGROUND_BUCKET;
  return `${projectUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/${encodeStoragePath(objectPath)}`;
}

export function buildSupabaseBackgroundVideos(
  env: SupabaseBackgroundEnv = process.env,
): GeneratedBackgroundVideo[] {
  return SUPABASE_BACKGROUND_OBJECTS.flatMap((background) => {
    const url = getSupabaseBackgroundPublicUrl(background.path, env);
    if (!url) {
      return [];
    }
    return [{ ...background, path: url }];
  });
}

export function resolveConfiguredBackgroundVideos(
  env: SupabaseBackgroundEnv = process.env,
): GeneratedBackgroundVideo[] {
  if (LOCAL_BACKGROUND_VIDEOS.length > 0) {
    return LOCAL_BACKGROUND_VIDEOS;
  }

  const remoteVideos = buildSupabaseBackgroundVideos(env);
  return remoteVideos;
}
