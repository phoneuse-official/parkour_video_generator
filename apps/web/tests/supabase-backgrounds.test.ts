import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("Supabase background configuration", () => {
  it("uses public Supabase Storage URLs when a project URL is configured", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co/";
    process.env.SUPABASE_BACKGROUND_BUCKET = "minecraft_parkour_backgrounds";

    const { BACKGROUND_VIDEOS } = await import("../config/backgroundVideos");

    assert.equal(
      BACKGROUND_VIDEOS[0]?.path,
      "https://example-project.supabase.co/storage/v1/object/public/minecraft_parkour_backgrounds/backgrounds/background-201.mp4",
    );
    assert.equal(BACKGROUND_VIDEOS[0]?.id, "background-201");
    assert.equal(BACKGROUND_VIDEOS[0]?.durationSec, 120);
  });
});
