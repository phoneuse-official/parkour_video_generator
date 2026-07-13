import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

import { repairDapitalProps } from "../lib/dapitalRepair";
import {
  createExclusiveVisualContractAuthority,
  type ExclusiveVisualContract,
} from "../lib/exclusiveVisualContract";
import { prepareTtsText } from "../lib/ttsText";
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
        text: "It's 1:03am and your long just popped up on the trading screen.",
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
        text: "The chart bounced while the next entry opened beside it.",
        speaker: "Stewie",
        audioUrl: "/generated/audio/two.mp3",
        durationInFrames: 75,
        broll: null,
        brolls: [broll("actual-failed-panel", 0, 75)],
        words: [],
        captionGroups: [],
      },
      {
        id: "seg-003",
        lineNumber: 3,
        text: "A second chart opens beside the notebook while Peter compares both trends.",
        speaker: "Peter",
        audioUrl: "/generated/audio/three.mp3",
        durationInFrames: 90,
        broll: null,
        brolls: [broll("third-panel", 0, 90)],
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

function withAuthority(
  input: MainCompositionInputProps,
  allowAiOnLineTwo: boolean,
): MainCompositionInputProps {
  const script = input.segments.map((segment) => `${segment.speaker}: ${segment.text}`).join("\n");
  return {
    ...input,
    authoritativeQualityContract: createExclusiveVisualContractAuthority({
      version: "golden-v1",
      companyId: "dapital",
      referenceId: "repair-authority",
      scriptSha256: createHash("sha256").update(script).digest("hex"),
      approved: true,
      errors: [],
      lines: input.segments.map((segment, index) => ({
        lineNumber: segment.lineNumber,
        spokenText: segment.text,
        expectation: "semantic",
        slot: index === 0 ? "hook_graphic" : "concept_visual",
        visualIntent: `line ${segment.lineNumber}`,
        assetIds: index === 0
          ? ["approved-real-line-one"]
          : index === 1
            ? (allowAiOnLineTwo ? [] : ["approved-real-line-two"])
            : (allowAiOnLineTwo ? ["approved-real-line-three"] : []),
        allowAiConcept: index === 1
          ? allowAiOnLineTwo
          : index === 2 && !allowAiOnLineTwo,
      })),
    }),
  };
}

async function useSubmittedContract(params: {
  submittedContract?: unknown;
}): Promise<ExclusiveVisualContract> {
  return params.submittedContract as ExclusiveVisualContract;
}

describe("Dapital repair planning", () => {
  it("uses the issue midpoint when TwelveLabs lineNumber disagrees with timestamps", async () => {
    const result = await repairDapitalProps({
      props: props(),
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: useSubmittedContract,
    });

    assert.equal(result.plan.actions[0]?.lineNumber, 2);
    assert.equal(result.plan.actions[0]?.originalTitle, "actual-failed-panel");
    assert.equal(result.plan.actions[0]?.status, "skipped");
    assert.match(result.plan.actions[0]?.reason ?? "", /server-authoritative contract/i);
  });

  it("removes flicker-length b-roll panels while planning repair variants", async () => {
    const result = await repairDapitalProps({
      props: props(),
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: useSubmittedContract,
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

  it("refuses AI repair when the server authority reserves real media for the failed line", async () => {
    const result = await repairDapitalProps({
      props: withAuthority(props(), false),
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: useSubmittedContract,
    });
    assert.equal(result.plan.actions[0]?.lineNumber, 2);
    assert.equal(result.plan.actions[0]?.status, "skipped");
    assert.match(result.plan.actions[0]?.reason ?? "", /approved real\/official media|AI repair is forbidden/i);
  });

  it("allows a bounded repair plan only on an AI-authorized contract line", async () => {
    const result = await repairDapitalProps({
      props: withAuthority(props(), true),
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: useSubmittedContract,
    });
    assert.equal(result.plan.actions[0]?.lineNumber, 2);
    assert.equal(result.plan.actions[0]?.status, "planned");
  });

  it("uses one still-image request for a repair target and never requests AI video", async () => {
    const duplicatedReport = report();
    duplicatedReport.issues = [
      duplicatedReport.issues[0]!,
      { ...duplicatedReport.issues[0]!, evidence: "The same failed panel remains mismatched." },
    ];
    let imageRequests = 0;
    let imageValidations = 0;
    let cachedImages = 0;
    const result = await repairDapitalProps({
      props: withAuthority(props(), true),
      report: duplicatedReport,
      sourceVariantId: "source",
      repairVariantId: "source-repair-static-only",
      rebuildCurrentContract: useSubmittedContract,
      imageDependencies: {
        generateImage: async (_prompt, options) => {
          imageRequests += 1;
          assert.equal(options?.requestAttempts, 1);
          assert.equal(options?.allowModelFallback, false);
          return Buffer.from("mock-png");
        },
        cacheImage: async () => {
          cachedImages += 1;
          return "/mock/dapital-repair.png";
        },
        validateImage: async () => {
          imageValidations += 1;
          return imageValidations > 1;
        },
      },
    });
    assert.equal(imageRequests, 1);
    assert.equal(cachedImages, 1);
    assert.deepEqual(result.plan.actions.map((action) => action.status), ["replaced", "skipped"]);
    assert.match(result.plan.actions[1]?.reason ?? "", /already repaired/i);
    const repaired = result.props.segments[1]?.brolls?.[0] ?? result.props.segments[1]?.broll;
    assert.equal(repaired?.mediaType, "image");
    assert.match(repaired?.url ?? "", /\.png$/);

    const source = await readFile(path.resolve(import.meta.dirname, "../lib/dapitalRepair.ts"), "utf8");
    assert.doesNotMatch(source, /videoGenClient|generateBrollVideoFromImage|-motion\.mp4/);
    const brollLayer = await readFile(path.resolve(import.meta.dirname, "../remotion/BRollLayer.tsx"), "utf8");
    assert.match(brollLayer, /const kenBurnsZoom = isStillBroll/);
  });

  it("reuses a validated cached still with zero image or video provider calls", async () => {
    let imageRequests = 0;
    let cacheWrites = 0;
    const result = await repairDapitalProps({
      props: withAuthority(props(), true),
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair-cached-static",
      rebuildCurrentContract: useSubmittedContract,
      imageDependencies: {
        validateImage: async () => true,
        generateImage: async () => {
          imageRequests += 1;
          return Buffer.from("must-not-run");
        },
        cacheImage: async () => {
          cacheWrites += 1;
          return "/mock/must-not-run.png";
        },
      },
    });
    assert.equal(imageRequests, 0);
    assert.equal(cacheWrites, 0);
    const repaired = result.props.segments[1]?.brolls?.[0] ?? result.props.segments[1]?.broll;
    assert.equal(repaired?.mediaType, "image");
    assert.match(repaired?.url ?? "", /\.png$/);
  });

  it("binds normalized caption props to the authority's original smart punctuation", async () => {
    const original = props();
    assert.ok(original.segments[1]);
    const originalText = "“The chart”—still showed #conviction before the bounce.";
    original.segments[1].text = originalText;
    const authorized = withAuthority(original, true);
    assert.ok(authorized.segments[1]);
    authorized.segments[1].text = prepareTtsText(originalText).captionText;

    const result = await repairDapitalProps({
      props: authorized,
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: useSubmittedContract,
    });
    assert.equal(result.plan.actions[0]?.status, "planned");
  });

  it("rejects a digest-valid authority that is not bound to the current repair segment text", async () => {
    const stale = withAuthority(props(), true);
    assert.ok(stale.segments[1]);
    stale.segments[1].text = "This line changed after the authority was persisted.";
    let rebuilds = 0;
    const result = await repairDapitalProps({
      props: stale,
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: async (params) => {
        rebuilds += 1;
        return params.submittedContract as ExclusiveVisualContract;
      },
    });
    assert.equal(rebuilds, 0);
    assert.equal(result.plan.actions[0]?.status, "skipped");
    assert.match(result.plan.actions[0]?.reason ?? "", /not bound to the current repair props/i);
  });

  it("rejects a previously valid authority when current inventory rebuilds a different digest", async () => {
    const input = withAuthority(props(), true);
    const result = await repairDapitalProps({
      props: input,
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: async (params) => ({
        ...(params.submittedContract as ExclusiveVisualContract),
        referenceId: "current-inventory-changed",
      }),
    });
    assert.equal(result.plan.actions[0]?.status, "skipped");
    assert.match(result.plan.actions[0]?.reason ?? "", /no longer current for the server inventory/i);
  });

  it("rejects non-Dapital props before rebuilding a current contract", async () => {
    const wrongCompany = withAuthority(props(), true);
    (wrongCompany as { companyId: string }).companyId = "cluely";
    let rebuilds = 0;
    const result = await repairDapitalProps({
      props: wrongCompany,
      report: report(),
      sourceVariantId: "source",
      repairVariantId: "source-repair",
      planOnly: true,
      rebuildCurrentContract: async (params) => {
        rebuilds += 1;
        return params.submittedContract as ExclusiveVisualContract;
      },
    });
    assert.equal(rebuilds, 0);
    assert.equal(result.plan.actions[0]?.status, "skipped");
    assert.match(result.plan.actions[0]?.reason ?? "", /not bound to Dapital/i);
  });
});
