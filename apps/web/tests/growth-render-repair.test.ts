import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { repairGrowthRenderProps } from "../lib/growthRenderRepair";
import type { MainCompositionInputProps, TwelveLabsGateReport } from "../lib/types";

function props(): MainCompositionInputProps {
  return {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "dapital",
    background: null,
    segments: [{
      id: "line-1",
      lineNumber: 1,
      text: "This sentence should remain exactly the same.",
      speaker: "Peter",
      audioUrl: "/generated/audio/original.mp3",
      durationInFrames: 120,
      broll: null,
      words: [
        { text: "This", startFrame: 0, endFrame: 20 },
        { text: "sentence", startFrame: 20, endFrame: 40 },
        { text: "should", startFrame: 40, endFrame: 60 },
        { text: "remain", startFrame: 60, endFrame: 80 },
      ],
      captionGroups: [{
        text: "This sentence should remain",
        startFrame: 0,
        endFrame: 80,
        words: [
          { text: "This", startFrame: 0, endFrame: 20 },
          { text: "sentence", startFrame: 20, endFrame: 40 },
          { text: "should", startFrame: 40, endFrame: 60 },
          { text: "remain", startFrame: 60, endFrame: 80 },
        ],
        layout: { fontSize: 70, lines: ["This sentence should remain"], tooDense: true },
      }],
    }],
  };
}

const report: TwelveLabsGateReport = {
  status: "completed",
  decision: "repair",
  publishScore: 78,
  summary: "caption needs repair",
  issues: [{
    startSec: 0,
    endSec: 2,
    type: "caption_unreadable",
    severity: "high",
    lineNumber: 1,
    evidence: "Caption is too dense.",
    suggestedAction: "adjust_captions",
  }],
  checks: {
    hookClearIn2s: true,
    scriptMatchesVisuals: true,
    captionsReadable: false,
    ctaVisible: true,
    brandSafe: true,
    musicNotOverpowering: true,
    backgroundNotDistracting: true,
    looksPublishReady: false,
  },
};

describe("growth props-only repair", () => {
  it("repairs caption layout without changing script or TTS", async () => {
    const original = props();
    const result = await repairGrowthRenderProps({
      props: original,
      report,
      sourceVariantId: "growth-one",
      repairVariantId: "growth-one-repair1",
      round: 1,
    });
    assert.equal(result.applied, 1);
    assert.equal(result.props.segments[0]?.text, original.segments[0]?.text);
    assert.equal(result.props.segments[0]?.audioUrl, original.segments[0]?.audioUrl);
    assert.equal(result.props.segments[0]?.captionGroups[0]?.layout.fontSize, 92);
    assert.equal(result.props.segments[0]?.captionGroups[0]?.layout.lines.length, 2);
    assert.equal(original.segments[0]?.captionGroups[0]?.layout.fontSize, 70);
    assert.equal(result.plan.actions[0]?.action, "tighten_caption");
  });
});
