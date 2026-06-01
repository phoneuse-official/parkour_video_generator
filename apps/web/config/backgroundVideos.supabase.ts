import { LOCAL_BACKGROUND_VIDEOS } from "@/config/backgroundVideos.local";
import type { GeneratedBackgroundVideo } from "@/config/backgroundVideos";

export const DEFAULT_SUPABASE_BACKGROUND_BUCKET = "minecraft_parkour_backgrounds";

const SUPABASE_BACKGROUND_OBJECTS: GeneratedBackgroundVideo[] = [
  { id: "background-201", path: "backgrounds/background-201.mp4", durationSec: 120 },
  { id: "background-202", path: "backgrounds/background-202.mp4", durationSec: 120 },
  { id: "background-203", path: "backgrounds/background-203.mp4", durationSec: 120 },
  { id: "background-204", path: "backgrounds/background-204.mp4", durationSec: 120 },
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
  const remoteVideos = buildSupabaseBackgroundVideos(env);
  return remoteVideos.length > 0 ? remoteVideos : LOCAL_BACKGROUND_VIDEOS;
}
