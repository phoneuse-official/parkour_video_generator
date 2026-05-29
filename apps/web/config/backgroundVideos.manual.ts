import type { BackgroundVideoOverride } from "@/config/backgroundVideos";

export const BACKGROUND_VIDEO_OVERRIDES: Record<
  string,
  BackgroundVideoOverride
> = {
  // Too much dark Nether footage makes the parkour feel like a muted news backdrop.
  "background-015": {
    companies: [],
    tags: ["dark", "nether"],
  },
};
