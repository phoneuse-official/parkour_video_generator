import assert from "node:assert/strict";
import test from "node:test";

import {
  applyBeatTimelineToFrameProps,
  buildSfxEventsFromBeatTimeline,
  buildViralQaReport,
  compileBeatTimelineFromScript,
  DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT,
} from "../lib/beatTimeline";
import {
  applyDapitalGalleryBrollToFrameProps,
  dapitalNeedsReadableEvidencePanel,
} from "../lib/dapitalBeatBroll";
import type { FrameSegment, MainCompositionInputProps } from "../lib/types";

function frameSegment(params: {
  lineNumber: number;
  speaker: string;
  text: string;
  durationInFrames: number;
}): FrameSegment {
  const tokens = params.text.split(/\s+/).filter(Boolean);
  const wordFrames = Math.max(2, Math.floor(params.durationInFrames / Math.max(1, tokens.length)));
  return {
    id: `seg-${params.lineNumber}`,
    lineNumber: params.lineNumber,
    text: params.text,
    speaker: params.speaker,
    audioUrl: "/generated/audio/test.mp3",
    durationInFrames: params.durationInFrames,
    broll: null,
    brolls: [],
    words: tokens.map((text, index) => ({
      text,
      startFrame: index * wordFrames,
      endFrame: Math.min(params.durationInFrames, Math.max(index * wordFrames + 1, (index + 1) * wordFrames)),
    })),
    captionGroups: [],
  };
}

function propsFromTimeline(): MainCompositionInputProps {
  const timeline = compileBeatTimelineFromScript(DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT);
  return {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "public/assets/dapital",
    background: null,
    segments: timeline.beats.map((beat) =>
      frameSegment({
        lineNumber: beat.lineNumber,
        speaker: beat.speaker,
        text: beat.spokenText,
        durationInFrames: Math.round(beat.durationSec * 30),
      }),
    ),
  };
}

test("compiles the Dapital language-arbitrage script into dense claim beats", () => {
  const timeline = compileBeatTimelineFromScript(DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT);
  const sfxEvents = buildSfxEventsFromBeatTimeline(timeline);
  const qa = buildViralQaReport(timeline, sfxEvents);

  assert.ok(timeline.beats.length >= 14);
  assert.equal(timeline.beats[0].function, "hook");
  assert.ok(timeline.beats.some((beat) => beat.function === "cta"));
  assert.ok(timeline.beats.filter((beat) => beat.evidenceCard.type !== "none").length >= 8);
  // Calibrated against the 12 reference winners (140-165 WPM), tuned to the
  // top of the band after operator feedback that ~155 felt draggy; 3-6
  // purposeful SFX (see av-recipe-findings.md in the research dir).
  assert.ok(sfxEvents.length >= 3 && sfxEvents.length <= 6, `sfx count ${sfxEvents.length}`);
  assert.notEqual(qa.status, "fail", qa.issues.map((issue) => issue.message).join("; "));
  assert.ok(
    qa.metrics.estimatedWpm >= 150 && qa.metrics.estimatedWpm <= 180,
    `wpm ${qa.metrics.estimatedWpm}`,
  );
});

test("applies beat timeline to render props with keyword captions, evidence broll, sfx, and QA", () => {
  const timeline = compileBeatTimelineFromScript(DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT);
  const props = applyBeatTimelineToFrameProps(propsFromTimeline(), timeline, {
    musicAssetPath: "assets/music/dapital-bed.mp3",
  });

  assert.equal(props.beatTimeline?.beats.length, timeline.beats.length);
  assert.equal(props.musicBed?.enabled, true);
  assert.ok((props.sfxEvents?.length ?? 0) >= 3 && (props.sfxEvents?.length ?? 0) <= 6);
  assert.equal(props.qualityReport?.viralQa?.status, "pass");
  assert.ok(props.segments.some((segment) => (segment.brolls?.length ?? 0) > 0));
  assert.ok(props.segments.every((segment) => segment.captionGroups.length > 0));
  assert.ok(
    props.segments.flatMap((segment) => segment.captionGroups).every((group) =>
      group.text.split(/\s+/).length <= 5
    ),
  );
});

test("replaces Dapital beat fallback visuals with approved gallery B-roll", async () => {
  const timeline = compileBeatTimelineFromScript(DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT);
  const beatProps = applyBeatTimelineToFrameProps(propsFromTimeline(), timeline);
  const galleryProps = await applyDapitalGalleryBrollToFrameProps(beatProps);
  const brolls = galleryProps.segments.flatMap((segment) => segment.brolls ?? []);
  const generatedBrolls = brolls.filter((broll) => broll.source === "generated");
  const openAiGeneratedBrolls = generatedBrolls.filter((broll) => !broll.url.startsWith("card://"));
  const manualBrolls = brolls.filter((broll) => broll.source === "manual");

  assert.ok(brolls.length >= 8);
  assert.ok(manualBrolls.length >= openAiGeneratedBrolls.length);
  assert.ok(openAiGeneratedBrolls.length <= 6, `OpenAI generated broll count ${openAiGeneratedBrolls.length}`);
  assert.ok(
    brolls
      .filter((broll) => broll.url.startsWith("card://"))
      .every((broll) => broll.attributionSource === "dapital_deterministic_evidence_card"),
  );
  assert.equal(
    brolls.filter((broll) => broll.url.includes("/assets/brand-reference/dapital/")).length,
    0,
  );
  assert.ok(brolls.some((broll) => broll.mediaType === "video"));
  assert.ok(brolls.every((broll) =>
    broll.query?.includes("dapital-approved-library") ||
    broll.query?.includes("dapital-deterministic-proof-card") ||
    broll.query?.includes("ai-generated") ||
    broll.query?.includes("official Dapital") ||
    broll.query?.includes("approved visual") ||
    broll.query?.includes("Dapital main app UI")
  ));
  assert.ok(
    brolls.every((broll) => !/\bstoryboard\b/i.test(`${broll.title ?? ""} ${broll.query ?? ""}`)),
    brolls.map((broll) => `${broll.title ?? ""} | ${broll.query ?? ""}`).join("\n"),
  );
});

test("can disable Dapital AI gap-fill while keeping approved library B-roll", async () => {
  const previousMax = process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER;
  process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER = "0";
  try {
    const timeline = compileBeatTimelineFromScript(DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT);
    const beatProps = applyBeatTimelineToFrameProps(propsFromTimeline(), timeline);
    const galleryProps = await applyDapitalGalleryBrollToFrameProps(beatProps);
    const brolls = galleryProps.segments.flatMap((segment) => segment.brolls ?? []);

    assert.ok(brolls.length >= 6);
    assert.equal(
      brolls.some((broll) => /^openai_/i.test(String(broll.attributionSource ?? ""))),
      false,
    );
    assert.ok(brolls.every((broll) => broll.query?.includes("dapital-approved-library") || broll.query?.includes("dapital-deterministic-proof-card") || broll.query?.includes("official Dapital") || broll.query?.includes("approved visual") || broll.query?.includes("Dapital main app UI")));
  } finally {
    if (previousMax === undefined) {
      delete process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER;
    } else {
      process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER = previousMax;
    }
  }
});

test("uses deterministic proof cards instead of OpenAI images for Dapital receipt evidence gaps", async () => {
  const segment = frameSegment({
    lineNumber: 1,
    speaker: "Peter",
    text: "So if the receipt does not match the chart, he never took the trade.",
    durationInFrames: 132,
  });
  const props: MainCompositionInputProps = {
    fps: 30,
    companyId: "dapital",
    companyAssetFolder: "public/assets/dapital",
    background: null,
    segments: [segment],
    beatTimeline: {
      version: "1.0",
      source: "manual",
      target: {
        wpmMin: 150,
        wpmMax: 180,
        beatDurationSecMin: 1.2,
        beatDurationSecMax: 3.4,
        maxSilentGapSec: 0.22,
        targetEvidenceCards: [1, 1],
        targetSfxEvents: [0, 1],
      },
      beats: [{
        id: "beat-proof-receipt",
        lineNumber: 1,
        speaker: "Peter",
        function: "proof",
        spokenText: segment.text,
        captionKeywords: ["receipt", "chart"],
        emphasisWords: ["receipt", "chart"],
        startSec: 0,
        durationSec: 4.4,
        evidenceCard: {
          type: "source_card",
          title: "RECEIPT CHECK",
          lines: ["receipt", "chart"],
          sourceRequired: true,
        },
        sfx: { trigger: "broll_in", type: "card_pop", reason: "test" },
        audio: {
          targetWpm: 165,
          emotion: "matter_of_fact",
          maxPauseMs: 120,
          playbackRate: 1,
        },
      }],
    },
  };

  const galleryProps = await applyDapitalGalleryBrollToFrameProps(props);
  const brolls = galleryProps.segments.flatMap((item) => item.brolls ?? []);
  const proofCard = brolls.find((broll) => broll.attributionSource === "dapital_deterministic_evidence_card");

  assert.ok(proofCard, brolls.map((broll) => `${broll.title} | ${broll.query}`).join("\n"));
  assert.ok(proofCard.url.startsWith("card://"));
  assert.equal(proofCard.title, "RECEIPT CHECK");
  assert.equal(brolls.some((broll) => /^openai_/i.test(String(broll.attributionSource ?? ""))), false);
});

test("classifies exact Dapital market claims as readable evidence visuals", () => {
  assert.equal(
    dapitalNeedsReadableEvidencePanel("SOL is up 11%, DOGE is down 8%, and English Twitter still has no idea."),
    true,
  );
  assert.equal(
    dapitalNeedsReadableEvidencePanel("That SOL long was stamped 14h before Fed."),
    true,
  );
  assert.equal(
    dapitalNeedsReadableEvidencePanel("An IPO bell and confetti hit before the feed woke up."),
    true,
  );
  assert.equal(
    dapitalNeedsReadableEvidencePanel("The crowd always shows up after the move is already gone."),
    false,
  );
});
