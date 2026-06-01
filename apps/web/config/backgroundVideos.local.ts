import type { GeneratedBackgroundVideo } from "@/config/backgroundVideos";

// Local Minecraft background slices served from public/generated/backgrounds.
// Used instead of the remote Supabase bucket so the studio renders fully offline
// (the bucket is unreachable, which left every video with a null background and a
// flickering fallback). Paths are /generated/ so BackgroundLayer resolves them via
// staticFile and cacheBackgroundVideo passes them through without any network call.
export const LOCAL_BACKGROUND_VIDEOS: GeneratedBackgroundVideo[] = [
  { id: "background-201", path: "/generated/backgrounds/background-201.mp4", durationSec: 120 },
  { id: "background-202", path: "/generated/backgrounds/background-202.mp4", durationSec: 120 },
  { id: "background-203", path: "/generated/backgrounds/background-203.mp4", durationSec: 120 },
  { id: "background-204", path: "/generated/backgrounds/background-204.mp4", durationSec: 120 },
];
