import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { computeBrollDensity } from "../lib/brollDensity";
import type { MainCompositionInputProps } from "../lib/types";

function props(segments: Array<{ frames: number; panels: Array<[number, number]> }>): MainCompositionInputProps {
  return {
    fps: 30,
    companyId: "cluely",
    companyAssetFolder: "cluely",
    background: null,
    segments: segments.map((segment, index) => ({
      id: `seg-${index}`,
      lineNumber: index,
      text: `line ${index}`,
      speaker: index % 2 === 0 ? "Peter" : "Stewie",
      audioUrl: `/generated/audio/${index}.mp3`,
      durationInFrames: segment.frames,
      broll: null,
      brolls: segment.panels.map(([startFrame, endFrame]) => ({
        url: "/generated/broll/x.mp4",
        startFrame,
        endFrame,
        source: "manual",
        mediaType: "video",
        query: "q",
        title: "t",
        anchorPhrase: null,
      })),
      words: [],
      captionGroups: [],
    })) as never,
  };
}

describe("broll density stats", () => {
  it("computes coverage, gaps and holds across segment boundaries", () => {
    // 3 segments x 150 frames (5s each, 15s total); panels cover 0-3s, 5-9s, 12-15s.
    const stats = computeBrollDensity(props([
      { frames: 150, panels: [[0, 90]] },
      { frames: 150, panels: [[0, 120]] },
      { frames: 150, panels: [[60, 150]] },
    ]));
    assert.equal(stats.totalSec, 15);
    assert.equal(stats.coveredSec, 10);
    assert.equal(stats.panelCount, 3);
    assert.equal(stats.maxGapSec, 3); // 9s-12s
    assert.equal(stats.minHoldSec, 3);
  });

  it("flags flicker holds, low coverage and long gaps", () => {
    // 40s video: one 1s flicker panel at the start, one 4s panel at 30s.
    const stats = computeBrollDensity(props([
      { frames: 600, panels: [[0, 30]] },
      { frames: 600, panels: [[300, 420]] },
    ]));
    assert.ok(stats.warnings.some((w) => /flicker/.test(w)), stats.warnings.join("; "));
    assert.ok(stats.warnings.some((w) => /covers/.test(w)), stats.warnings.join("; "));
    assert.ok(stats.warnings.some((w) => /uncovered stretch/.test(w)), stats.warnings.join("; "));
  });

  it("stays quiet on dapital-band pacing", () => {
    // 30s video, 10 panels of 2.4s each back-to-back-ish: 80% coverage.
    const segments = Array.from({ length: 10 }, () => ({
      frames: 90,
      panels: [[0, 72]] as Array<[number, number]>,
    }));
    const stats = computeBrollDensity(props(segments));
    assert.equal(stats.coveragePct, 80);
    assert.deepEqual(stats.warnings, []);
  });
});
