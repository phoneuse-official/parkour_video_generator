import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { backgroundPenalty } from "../lib/creativeDiversity";

describe("background diversity scoring", () => {
  it("penalizes backgrounds recently used by the same company across profile slots", () => {
    const penalty = backgroundPenalty({
      companyId: "interviewcoder",
      profileSlot: 2,
      background: {
        id: "minecraft-background-010",
        path: "https://example-project.supabase.co/storage/v1/object/public/minecraft_parkour_backgrounds/minecraft/background-010.mp4",
        durationSec: 1200,
      },
      startSec: 420,
      recentUsage: [
        {
          companyId: "interviewcoder",
          profileSlot: 7,
          variantId: "other-video",
          backgroundId: "minecraft-background-010",
          backgroundStartBucket: 12,
        },
      ],
    });

    assert.equal(penalty >= 200, true);
  });
});
