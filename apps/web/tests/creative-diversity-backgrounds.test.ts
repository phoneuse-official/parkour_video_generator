import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  attachBackgroundToStyle,
  backgroundPenalty,
  createCreativeProfile,
} from "../lib/creativeDiversity";

describe("background diversity scoring", () => {
  it("provides more than 64 subtitle variants per company", () => {
    const subtitleVariants = new Set<string>();
    for (let index = 0; index < 1000; index += 1) {
      const style = createCreativeProfile({
        companyId: "interviewcoder",
        variantId: `subtitle-variant-${index}`,
      });
      subtitleVariants.add(
        `${style.captionPreset}:${style.captionPalette}:${style.captionAnimation}`,
      );
    }

    assert.equal(subtitleVariants.size, 120);
    assert.equal(subtitleVariants.size > 64, true);
  });

  it("provides subtle voice variations for creative variants", () => {
    const voiceVariations = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      const style = createCreativeProfile({
        companyId: "interviewcoder",
        variantId: `voice-variant-${index}`,
      });
      voiceVariations.add(style.voiceVariation);
    }

    assert.equal(voiceVariations.size, 5);
  });

  it("spreads Stewie asset variants across creative variants", () => {
    const stewieAssetVariants = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      const style = createCreativeProfile({
        companyId: "interviewcoder",
        variantId: `stewie-asset-variant-${index}`,
      });
      stewieAssetVariants.add(style.stewieAssetVariant);
    }

    assert.deepEqual(stewieAssetVariants, new Set(["stewie_clean", "stewie_nano"]));
  });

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

  it("penalizes short background clips used inside recent background combinations", () => {
    const penalty = backgroundPenalty({
      companyId: "interviewcoder",
      profileSlot: 2,
      background: {
        id: "background-205-010",
        path: "/generated/backgrounds/background-205-010.mp4",
        durationSec: 7.4,
      },
      startSec: 0,
      recentUsage: [
        {
          companyId: "interviewcoder",
          profileSlot: 7,
          variantId: "other-video",
          backgroundId: "background-207-001",
          backgroundClipIds: ["background-207-001", "background-205-010"],
          backgroundStartBucket: 0,
        },
      ],
    });

    assert.equal(penalty >= 200, true);
  });

  it("records every selected background clip in the visual style", () => {
    const profile = createCreativeProfile({
      companyId: "interviewcoder",
      variantId: "variant-a",
    });
    const style = attachBackgroundToStyle({
      companyId: "interviewcoder",
      visualStyle: profile,
      background: {
        id: "background-205-001",
        path: "/generated/backgrounds/background-205-001.mp4",
        startSec: 0,
        durationSec: 5.2,
        clips: [
          {
            id: "background-205-001",
            path: "/generated/backgrounds/background-205-001.mp4",
            startSec: 0,
            durationSec: 5.2,
          },
          {
            id: "background-206-001",
            path: "/generated/backgrounds/background-206-001.mp4",
            startSec: 0,
            durationSec: 6.6,
          },
        ],
      },
    });

    assert.deepEqual(style.backgroundClipIds, ["background-205-001", "background-206-001"]);
  });
});
