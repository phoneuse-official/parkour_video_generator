import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { repairDapitalProps } from "../lib/dapitalRepair";
import type { FrameBroll, MainCompositionInputProps, TwelveLabsGateReport } from "../lib/types";

function broll(title: string, startFrame: number, endFrame: number): FrameBroll {
  return {
    url: `/generated/broll/${title}.mp4`,
    startFrame,
    endFrame,
    source: "manual",
    mediaType: "video",
    title,
    query: title,
    anchorPhrase: null,
  };
}

function props(): MainCompositionInputProps {
  return {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "dapital",
    background: null,
    segments: [
      {
        id: "seg-001",
        lineNumber: 1,
        text: "It's 1:03am and your long just popped up on my Dapital feed.",
        speaker: "Peter",
        audioUrl: "/generated/audio/one.mp3",
        durationInFrames: 229,
        broll: null,
        brolls: [
          broll("hook", 0, 92),
          broll("concept", 100, 196),
          broll("too-short-tail", 204, 229),
        ],
        words: [],
        captionGroups: [],
      },
      {
        id: "seg-002",
        lineNumber: 2,
        text: "Nah, that was conviction. It was about to bounce.",
        speaker: "Stewie",
        audioUrl: "/generated/audio/two.mp3",
        durationInFrames: 75,
        broll: null,
        brolls: [broll("actual-failed-panel", 0, 75)],
        words: [],
        captionGroups: [],
      },
    ],
  } as MainCompositionInputProps;
}

function report(): TwelveLabsGateReport {
  return {
    decision: "repair",
    publishScore: 65,
    issues: [
      {
        startSec: 7.6,
        endSec: 10.1,
        type: "broll_mismatch",
        severity: "high",
        lineNumber: 1,
        evidence: "The visual contradicts the line about a bounce.",
        suggestedAction: "replace_broll",
      },
    ],
  } as TwelveLabsGateReport;
}

describe("Dapital repair planning", () => {
  it("uses the issue midpoint when TwelveLabs lineNumber disagrees with timestamps", async () => {
    const result = await repairDapitalProps({
      props: props(),
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
    });

    assert.equal(result.plan.actions[0]?.lineNumber, 2);
    assert.equal(result.plan.actions[0]?.originalTitle, "actual-failed-panel");
  });

  it("removes flicker-length b-roll panels while planning repair variants", async () => {
    const result = await repairDapitalProps({
      props: props(),
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
    });
    const shortPanels = result.props.segments.flatMap((segment) =>
      (segment.brolls ?? (segment.broll ? [segment.broll] : [])).filter(
        (item) => item.endFrame - item.startFrame < 42,
      ),
    );

    assert.deepEqual(shortPanels, []);
    assert.deepEqual(
      result.props.segments[0]?.brolls?.map((item) => [item.startFrame, item.endFrame, item.title]),
      [
        [0, 92, "hook"],
        [100, 229, "concept"],
      ],
    );
  });
});
