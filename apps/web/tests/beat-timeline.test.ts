import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import {
  applyBeatTimelineToFrameProps,
  buildSfxEventsFromBeatTimeline,
  buildViralQaReport,
  compileBeatTimelineFromSegments,
  compileBeatTimelineFromScript,
  DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT,
} from "../lib/beatTimeline";
import type { FrameSegment, MainCompositionInputProps } from "../lib/types";

const DAPITAL_FIXTURE_MANIFESTS = [
  "dapital-user-provided-authority-speedclips-v01.yaml",
  "dapital-user-provided-memes-v01.yaml",
  "dapital-user-provided-family-guy-memes-v01.yaml",
  "dapital-secondary-meme-hook-candidates-v01.yaml",
  "dapital-clean-hook-review-v04.yaml",
  "dapital-stock-intake-v01.yaml",
  "dapital-real-market-context-v01.yaml",
  "clips.yaml",
  "dapital-official-drive-assets-v01.yaml",
] as const;

const originalDapitalLibraryRoot = process.env.DAPITAL_BROLL_LIBRARY_ROOT;
const originalGeneratedDir = process.env.GENERATED_DIR;
let dapitalFixtureRoot: string | undefined;
let dapitalBeatBrollModule: Promise<typeof import("../lib/dapitalBeatBroll")> | undefined;

async function loadDapitalBeatBrollFixture(): Promise<typeof import("../lib/dapitalBeatBroll")> {
  if (dapitalBeatBrollModule) {
    return dapitalBeatBrollModule;
  }

  dapitalFixtureRoot = await mkdtemp(path.join(tmpdir(), "parkourforge-dapital-broll-"));
  const manifestsDir = path.join(dapitalFixtureRoot, "manifests");
  const clipsDir = path.join(dapitalFixtureRoot, "clips");
  await Promise.all([
    mkdir(manifestsDir, { recursive: true }),
    mkdir(clipsDir, { recursive: true }),
  ]);

  const searchableScriptText = DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT
    .replace(/[^a-z0-9]+/gi, " ")
    .trim();
  for (const [manifestIndex, manifestName] of DAPITAL_FIXTURE_MANIFESTS.entries()) {
    const clips = [];
    for (let clipIndex = 0; clipIndex < 4; clipIndex += 1) {
      const clipId = `ci_fixture_${manifestIndex}_${clipIndex}`;
      const localPath = `clips/${clipId}.mp4`;
      await writeFile(path.join(dapitalFixtureRoot, localPath), Buffer.alloc(64, manifestIndex + clipIndex + 1));
      clips.push([
        `- clip_id: ${clipId}`,
        `  local_path: ${localPath}`,
        "  creator_handle: trydapital",
        `  summary: ${searchableScriptText}`,
        "  group: official_drive_product_workflow",
        "  rights:",
        "    rights_status: official_brand_content",
        "    allowed_use:",
        "      - production",
        "  qa:",
        "    status: pass",
        "  slot_types:",
        "    - hook_graphic",
        "    - proof_source",
        "    - concept_visual",
        "    - reaction_meme",
        "    - product_bridge",
        "    - cta_card",
        "  semantic_tags:",
        "    - dapital_official",
        "    - market_context",
        "    - trading_chart",
        "    - product_workflow",
        "    - app_ui",
        "    - cta",
        "  asset_intents:",
        "    - product_ui",
        "    - screen_recording",
        "    - trading_dashboard",
        "    - cta_visual",
        "  meme_categories:",
        "    - reaction",
        "  hook_use_cases:",
        "    - opening_reaction",
        "  hook_eligible: true",
        "  selection_priority: primary_hook",
        "  width: 1920",
        "  height: 1080",
        "  duration_sec: 4",
      ].join("\n"));
    }
    await writeFile(path.join(manifestsDir, manifestName), `${clips.join("\n")}\n`);
  }

  process.env.DAPITAL_BROLL_LIBRARY_ROOT = dapitalFixtureRoot;
  process.env.GENERATED_DIR = path.join(dapitalFixtureRoot, "generated");
  dapitalBeatBrollModule = import("../lib/dapitalBeatBroll");
  return dapitalBeatBrollModule;
}

after(async () => {
  if (originalDapitalLibraryRoot === undefined) {
    delete process.env.DAPITAL_BROLL_LIBRARY_ROOT;
  } else {
    process.env.DAPITAL_BROLL_LIBRARY_ROOT = originalDapitalLibraryRoot;
  }
  if (originalGeneratedDir === undefined) {
    delete process.env.GENERATED_DIR;
  } else {
    process.env.GENERATED_DIR = originalGeneratedDir;
  }
  if (dapitalFixtureRoot) {
    await rm(dapitalFixtureRoot, { recursive: true, force: true });
  }
});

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

test("separates semantic, official-product, literal-source, and CTA evidence burdens", () => {
  const timeline = compileBeatTimelineFromSegments([
    { lineNumber: 1, speaker: "Peter", text: "Exactly. I trusted the bold caption and skipped the link." },
    { lineNumber: 2, speaker: "Stewie", text: "Okay, what do I actually do with that?" },
    { lineNumber: 3, speaker: "Peter", text: "Cluely keeps relevant live context organized while I answer." },
    { lineNumber: 4, speaker: "Stewie", text: "The overlay stays hidden on screen share." },
    { lineNumber: 5, speaker: "Peter", text: "Conversion improved by 20 percent." },
    { lineNumber: 6, speaker: "Stewie", text: "Three teams reported the same result." },
    { lineNumber: 7, speaker: "Peter", text: "I read a comment before replying." },
    { lineNumber: 8, speaker: "Stewie", text: "Search Cluely for the checklist." },
  ], { appendCta: false });

  const byLine = new Map(timeline.beats.map((beat) => [beat.lineNumber, beat]));
  assert.equal(byLine.get(1)?.evidenceCard.expectation, "semantic");
  assert.equal(byLine.get(1)?.evidenceCard.sourceRequired, false);
  assert.equal(byLine.get(2)?.evidenceCard.expectation, "semantic");
  assert.equal(byLine.get(3)?.evidenceCard.expectation, "official_product");
  assert.equal(byLine.get(3)?.evidenceCard.sourceRequired, false);
  assert.equal(byLine.get(4)?.evidenceCard.expectation, "official_product");
  assert.equal(byLine.get(5)?.evidenceCard.expectation, "literal_source");
  assert.equal(byLine.get(5)?.evidenceCard.sourceRequired, true);
  assert.equal(byLine.get(6)?.evidenceCard.expectation, "literal_source");
  assert.equal(byLine.get(6)?.evidenceCard.sourceRequired, true);
  assert.equal(byLine.get(7)?.evidenceCard.expectation, "semantic");
  assert.notEqual(byLine.get(7)?.function, "cta");
  assert.equal(byLine.get(8)?.evidenceCard.expectation, "cta");
  assert.equal(byLine.get(8)?.function, "cta");
});

test("requires official product visuals for Dapital capabilities without treating them as external sources", () => {
  const timeline = compileBeatTimelineFromSegments([
    { lineNumber: 1, speaker: "Peter", text: "Dapital keeps market posts together while I compare them." },
    { lineNumber: 2, speaker: "Stewie", text: "The performance-ranked trading feed keeps those posts organized." },
    { lineNumber: 3, speaker: "Peter", text: "What should I compare now?" },
  ], { appendCta: false });

  assert.equal(timeline.beats[0]?.evidenceCard.expectation, "official_product");
  assert.equal(timeline.beats[1]?.evidenceCard.expectation, "official_product");
  assert.equal(timeline.beats[0]?.evidenceCard.sourceRequired, false);
  assert.equal(timeline.beats[1]?.evidenceCard.sourceRequired, false);
  assert.equal(timeline.beats[2]?.evidenceCard.expectation, "semantic");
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
  const { applyDapitalGalleryBrollToFrameProps } = await loadDapitalBeatBrollFixture();
  const timeline = compileBeatTimelineFromScript(DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT);
  const beatProps = applyBeatTimelineToFrameProps(propsFromTimeline(), timeline);
  const galleryProps = await applyDapitalGalleryBrollToFrameProps(beatProps);
  const brolls = galleryProps.segments.flatMap((segment) => segment.brolls ?? []);
  const generatedBrolls = brolls.filter((broll) => broll.source === "generated");
  const manualBrolls = brolls.filter((broll) => broll.source === "manual");

  assert.ok(brolls.length >= 8);
  assert.ok(manualBrolls.length >= generatedBrolls.length);
  assert.ok(generatedBrolls.length <= 6, `generated broll count ${generatedBrolls.length}`);
  assert.equal(brolls.filter((broll) => broll.url.startsWith("card://")).length, 0);
  assert.equal(
    brolls.filter((broll) => broll.url.includes("/assets/brand-reference/dapital/")).length,
    0,
  );
  assert.ok(brolls.some((broll) => broll.mediaType === "video"));
  assert.ok(brolls.every((broll) =>
    broll.query?.includes("dapital-approved-library") ||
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
  const { applyDapitalGalleryBrollToFrameProps } = await loadDapitalBeatBrollFixture();
  const previousMax = process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER;
  process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER = "0";
  try {
    const timeline = compileBeatTimelineFromScript(DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT);
    const beatProps = applyBeatTimelineToFrameProps(propsFromTimeline(), timeline);
    const galleryProps = await applyDapitalGalleryBrollToFrameProps(beatProps);
    const brolls = galleryProps.segments.flatMap((segment) => segment.brolls ?? []);

    assert.ok(brolls.length >= 6);
    assert.equal(brolls.filter((broll) => broll.source === "generated").length, 0);
    assert.ok(brolls.every((broll) => broll.query?.includes("dapital-approved-library") || broll.query?.includes("official Dapital") || broll.query?.includes("approved visual") || broll.query?.includes("Dapital main app UI")));
  } finally {
    if (previousMax === undefined) {
      delete process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER;
    } else {
      process.env.DAPITAL_AI_BROLL_MAX_PER_RENDER = previousMax;
    }
  }
});

test("classifies exact Dapital market claims as readable evidence visuals", async () => {
  const { dapitalNeedsReadableEvidencePanel } = await loadDapitalBeatBrollFixture();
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
