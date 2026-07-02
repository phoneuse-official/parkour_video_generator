import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildSupabaseBackgroundVideos } from "../config/backgroundVideos.supabase";

describe("Supabase background configuration", () => {
  it("prefers local generated clips even when Supabase is configured", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co/";
    process.env.SUPABASE_BACKGROUND_BUCKET = "minecraft_parkour_backgrounds";

    const { BACKGROUND_VIDEOS } = await import("../config/backgroundVideos");
    const { LOCAL_BACKGROUND_VIDEOS } = await import("../config/backgroundVideos.local");

    // The local pool is the source of truth for the count so growing the
    // registry (e.g. importing new segment batches) never breaks this test.
    assert.equal(BACKGROUND_VIDEOS.length, LOCAL_BACKGROUND_VIDEOS.length);
    assert.ok(BACKGROUND_VIDEOS.length >= 758, `pool shrank to ${BACKGROUND_VIDEOS.length}`);
    assert.equal(BACKGROUND_VIDEOS[0]?.id, "background-201-001");
    assert.equal(BACKGROUND_VIDEOS[0]?.path, "/generated/backgrounds/background-201-001.mp4");
  });

  it("uses both Supabase background folders for a larger randomization pool", () => {
    const videos = buildSupabaseBackgroundVideos({
      NEXT_PUBLIC_SUPABASE_URL: "https://example-project.supabase.co/",
      SUPABASE_BACKGROUND_BUCKET: "minecraft_parkour_backgrounds",
    });

    assert.equal(videos.length, 41);
    assert.equal(
      videos.filter((video) => video.path.includes("/backgrounds/")).length,
      4,
    );
    assert.equal(
      videos.filter((video) => video.path.includes("/minecraft/")).length,
      37,
    );
    assert.ok(videos.some((video) => video.id === "minecraft-background-002"));
    assert.ok(videos.some((video) => video.id === "minecraft-vibeloopzz-mute"));
    assert.ok(
      videos.some((video) =>
        video.path.endsWith("/minecraft/Cobalt%20TikTok%20Rephyr2000%20Mute.mp4"),
      ),
    );
  });
});
