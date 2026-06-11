import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { generatedSegmentAudioFileName } from "../lib/generatedAudio";

describe("generated segment audio filenames", () => {
  it("changes when the spoken text changes for the same variant and segment", () => {
    const base = {
      scopedVariantId: "kled-example-v1",
      segmentIndex: 0,
      speaker: "stewie",
      voiceVariation: "natural" as const,
    };

    const first = generatedSegmentAudioFileName({
      ...base,
      spokenText: "Apple pays Google a billion dollars a year.",
    });
    const second = generatedSegmentAudioFileName({
      ...base,
      spokenText: "Your camera roll might be worth more than you think.",
    });

    assert.notEqual(first, second);
  });

  it("changes when the voice variation changes", () => {
    const base = {
      scopedVariantId: "kled-example-v1",
      segmentIndex: 0,
      speaker: "stewie",
      spokenText: "Apple pays Google a billion dollars a year.",
    };

    const natural = generatedSegmentAudioFileName({
      ...base,
      voiceVariation: "natural",
    });
    const bright = generatedSegmentAudioFileName({
      ...base,
      voiceVariation: "bright",
    });

    assert.notEqual(natural, bright);
  });
});
