import "server-only";

import { createHash } from "node:crypto";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { capSfxEventDensity } from "@/lib/beatTimeline";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import { validateLocalImageFile } from "@/lib/localImageDecode";
import { generateImageWithOpenAI } from "@/lib/openai";
import { cacheDapitalLibraryClipUrl, listDapitalLibraryCandidatesForSlot, rotateNearTopCandidates, type DapitalLibrarySlot } from "@/lib/dapitalBrollLibrary";
import { hookGraphicPrompt } from "@/lib/studioBroll";
import type {
  BeatTimelineBeat,
  FrameBroll,
  FrameSegment,
  MainCompositionInputProps,
  PlannedSegment,
  SfxEvent,
} from "@/lib/types";

type CluelySlot =
  | "reaction_meme"
  | "hook_pressure"
  | "sales_call"
  | "interview_call"
  | "meeting_call"
  | "invisible_overlay"
  | "product_bridge"
  | "cta";

function hashValue(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function isTestRuntime(): boolean {
  return process.env.NODE_ENV === "test" ||
    process.env.npm_lifecycle_event === "test" ||
    process.env.NODE_TEST_CONTEXT === "child-v8";
}

function slotForText(text: string, beatFunction?: BeatTimelineBeat["function"], speaker?: string): CluelySlot {
  const lower = text.toLowerCase();
  // Stewie's panic/reaction lines are meme punctuation moments.
  if (
    speaker?.toLowerCase() === "stewie" &&
    beatFunction !== "cta" &&
    /\b(cooked|panic|freeze|frozen|sweat|silence|bro|nah|over for me|word-vomit|blank|blue-screen)\b/.test(lower) &&
    !/\bcluely\b/.test(lower)
  ) {
    return "reaction_meme";
  }
  if (beatFunction === "cta" || /\b(comment|drop|send|checklist|cluelypeter20|closer|clutch|invisible)\b/.test(lower)) {
    return "cta";
  }
  if (/\bcluely|overlay|hidden|screen-share|screenshare|gpu|metal|directx|invisible|bot|recording\b/.test(lower)) {
    return "product_bridge";
  }
  if (/\bsales|closer|prospect|price|discount|deal|objection|reps?|close\b/.test(lower)) {
    return "sales_call";
  }
  if (/\binterview|interviewer|curveball|answer|question|composure|freeze|panic\b/.test(lower)) {
    return "interview_call";
  }
  if (/\bmeeting|client|call|zoom|screen|share|negotiation|manager|performance review\b/.test(lower)) {
    return "meeting_call";
  }
  if (/\bsilence|sweat|word-vomit|brain|blue-screen|panic|cooked|ghosts?|ramble\b/.test(lower)) {
    return "hook_pressure";
  }
  return "meeting_call";
}

function isProductSlot(slot: CluelySlot): boolean {
  return slot === "product_bridge" || slot === "cta";
}

function promptForSlot(params: {
  slot: CluelySlot;
  spokenText: string;
  context: string;
}): string {
  if (params.slot === "hook_pressure") {
    // Hooks need thumbnail-grade stopping power: big claim typography, a
    // giant number, dramatic composite — the studio hook template (the
    // format the operator's reference images come from), not a muted
    // no-text scene like the other slots.
    return hookGraphicPrompt(`${params.spokenText} ${params.context}`.slice(0, 400), "cluely");
  }
  const base = [
    "Create a realistic horizontal 16:9 B-roll image for a fast TikTok-style Cluely Peter/Stewie video.",
    "The image should be concrete, cinematic, and easy to understand at a glance.",
    "Do not include Peter, Stewie, Family Guy characters, logos, captions, subtitles, readable text, fake app UI, fake claims, fake pricing, or watermark.",
    "If screens appear, keep text unreadable or abstract. Do not show hacking, cheating, spyware, exposed/scam visuals, or anything that makes Cluely look malicious.",
    `Script line: ${params.spokenText}`,
    `Nearby context: ${params.context}`,
  ];
  const slotPrompt: Record<CluelySlot, string> = {
    reaction_meme:
      "Show an exaggerated comedic reaction moment: a person frozen mid-panic on a video call, overly dramatic office lighting, meme-energy composition.",
    hook_pressure:
      "Show a stressed professional on a live video call at a laptop, frozen before answering, with subtle blue assistant glow and tense call-room lighting.",
    sales_call:
      "Show a realistic sales call moment: a rep in headphones at a laptop after naming a price, sitting silently while the prospect thinks, tense but premium office lighting.",
    interview_call:
      "Show a realistic remote job interview: candidate in headphones facing a laptop video call, pausing calmly after a hard question, subtle helpful overlay glow without readable UI.",
    meeting_call:
      "Show a realistic high-pressure meeting or client call: person about to answer while a video-call grid is blurred on screen, subtle real-time assistance glow, premium blue tone.",
    invisible_overlay:
      "Show a screen-share meeting setup from behind the laptop: presenter looking at camera, subtle private overlay glow visible only to them, no readable UI or text.",
    product_bridge:
      "Show Cluely as a tasteful real-time call assistant concept: laptop video call, subtle private prompt panel glow, clean blue premium workspace, no readable UI or claims.",
    cta:
      "Show a clean Cluely-style brand close concept: premium blue workspace, laptop call setup, subtle assistant glow, space for CTA overlay but no text in the image.",
  };
  return [...base, slotPrompt[params.slot]].join("\n");
}

async function generateCluelyAiBroll(params: {
  slot: CluelySlot;
  spokenText: string;
  context: string;
  seed: string;
}): Promise<string | null> {
  if (isTestRuntime()) {
    return null;
  }
  const prompt = promptForSlot(params);
  const filename = `cluely-ai-${hashValue(`${params.seed}:${params.slot}:${params.spokenText}:${prompt}`).slice(0, 16)}.png`;
  const outputPath = path.join(GENERATED_BROLL_DIR, filename);
  // Same seed+slot+text hashes to the same file — reuse it instead of
  // burning daily image budget on re-renders of the same script.
  if (await validateLocalImageFile(outputPath).then((ok) => ok !== false).catch(() => false)) {
    return generatedAssetUrl("broll", filename);
  }
  try {
    const bytes = await generateImageWithOpenAI(prompt, { size: "1536x1024" });
    await writeFile(outputPath, bytes);
    const validation = await validateLocalImageFile(outputPath);
    if (validation === false) {
      return null;
    }
    return generatedAssetUrl("broll", filename);
  } catch (error) {
    console.warn("[cluelyBeatBroll] AI B-roll generation failed:", error);
    return null;
  }
}

function wordFrameForAnchor(segment: FrameSegment, anchor: RegExp): number {
  const word = segment.words.find((item) => anchor.test(item.text));
  return word?.startFrame ?? 0;
}

function startFrameForSlot(segment: FrameSegment, slot: CluelySlot): number {
  if (slot === "product_bridge") {
    return wordFrameForAnchor(segment, /\bcluely|overlay|hidden|screen|real-time|live\b/i);
  }
  if (slot === "cta") {
    return wordFrameForAnchor(segment, /\bcomment|drop|send|checklist|cluely|closer|clutch|invisible\b/i);
  }
  if (slot === "sales_call") {
    return wordFrameForAnchor(segment, /\bsales|price|deal|prospect|discount|closer\b/i);
  }
  if (slot === "interview_call") {
    return wordFrameForAnchor(segment, /\binterview|question|answer|curveball|panic|freeze\b/i);
  }
  return 0;
}

// Longer holds (operator feedback: video b-roll was cutting too choppy).
function durationFramesForSlot(slot: CluelySlot, segment: FrameSegment, startFrame: number): number {
  const target =
    slot === "product_bridge" ? 200 :
    slot === "cta" ? 180 :
    slot === "hook_pressure" ? 120 :
    slot === "reaction_meme" ? 96 :
    150;
  return Math.max(42, Math.min(target, segment.durationInFrames - startFrame));
}

/** Stretches a chosen b-roll toward the segment end (bounded by BRollLayer's
 * per-media display caps) so long lines are not left with bare tails. */
function extendBrollToSegment(broll: FrameBroll, segment: FrameSegment): FrameBroll {
  const tail = segment.durationInFrames - broll.endFrame;
  if (tail <= 36) {
    return broll;
  }
  const isProductish = /product|cta|proof/i.test(`${broll.query ?? ""} ${broll.title ?? ""}`);
  const capFrames = broll.mediaType === "video" || broll.mediaType === "gif"
    ? (isProductish ? 216 : 168)
    : 174;
  return {
    ...broll,
    endFrame: Math.min(segment.durationInFrames, Math.max(broll.endFrame, broll.startFrame + capFrames)),
  };
}

function contextForSegment(inputProps: MainCompositionInputProps, segment: FrameSegment): string {
  const index = inputProps.segments.findIndex((item) => item.id === segment.id);
  const start = Math.max(0, index - 2);
  const end = Math.min(inputProps.segments.length, index + 3);
  return inputProps.segments
    .slice(start, end)
    .map((item) => `${item.speaker}: ${item.text}`)
    .join("\n")
    .slice(0, 1000);
}

function seedFromInputProps(inputProps: MainCompositionInputProps): string {
  return hashValue(inputProps.segments.map((segment) => segment.audioUrl || segment.text).join("|")).slice(0, 10);
}

function brandReferenceBroll(segment: FrameSegment, slot: CluelySlot): FrameBroll {
  const startFrame = Math.max(0, Math.min(segment.durationInFrames - 1, startFrameForSlot(segment, slot)));
  const durationFrames = durationFramesForSlot(slot, segment, startFrame);
  return {
    url: "/assets/brand-reference/cluely/homepage.png",
    startFrame,
    endFrame: Math.min(segment.durationInFrames, startFrame + durationFrames),
    source: "manual",
    mediaType: "image",
    query: `cluely approved brand reference | ${slot}`,
    title: slot === "cta" ? "Cluely CTA brand reference" : "Cluely product reference",
    anchorPhrase: null,
    attributionSource: "cluely_brand_reference",
  };
}

const LIBRARY_SLOT_BY_CLUELY_SLOT: Record<CluelySlot, DapitalLibrarySlot> = {
  reaction_meme: "reaction_meme",
  hook_pressure: "hook_graphic",
  sales_call: "concept_visual",
  interview_call: "concept_visual",
  meeting_call: "concept_visual",
  invisible_overlay: "proof_source",
  product_bridge: "product_bridge",
  cta: "cta_card",
};

/** Gallery with a quality bar. Official brand clips (post-reveal) and curated
 * reaction memes always qualify; STOCK clips must score well above the generic
 * slot-match band (~120-130 observed) to beat AI generation — weak stock
 * matches were crowding out AI images (operator feedback). */
const CLUELY_STOCK_MIN_SCORE = 140;

async function galleryBrollForSegment(params: {
  segment: FrameSegment;
  slot: CluelySlot;
  text: string;
  usedBrollUrls: Set<string>;
  isPreReveal: boolean;
  seed: string;
}): Promise<FrameBroll | null> {
  const librarySlot = LIBRARY_SLOT_BY_CLUELY_SLOT[params.slot];
  if (params.isPreReveal && (librarySlot === "product_bridge" || librarySlot === "cta_card")) {
    return null;
  }
  const planned: PlannedSegment = {
    id: `${params.segment.id}-${params.slot}`,
    lineNumber: params.segment.lineNumber,
    rawLine: `${params.segment.speaker}: ${params.text}`,
    text: params.text,
    scriptMode: params.segment.scriptMode,
    speaker: params.segment.speaker,
    speakerSource: "inferred",
    manualBroll: null,
    highlightPhrases: [],
    highlightSource: "none",
    brollPlan: {
      decisionSource: "director",
      sopSlotType: librarySlot,
      visualType: librarySlot === "reaction_meme" ? "reaction_meme" : "playbook_visual",
      searchQuery: `${params.text} cluely approved library`,
      reactionQuery: librarySlot === "reaction_meme" ? params.text : "",
      generationPrompt: "",
      anchorPhrase: null,
      confidence: 1,
      visualReason: `Cluely slot ${params.slot} mapped to library slot ${librarySlot}.`,
      reuseReason: "none",
    },
  };
  const candidates = rotateNearTopCandidates(
    await listDapitalLibraryCandidatesForSlot({
      companyId: "cluely",
      slot: librarySlot,
      limit: 4,
      segment: planned,
    }),
    (candidate) => candidate.score,
    `${params.seed}:${librarySlot}:${params.segment.lineNumber}`,
  );
  for (const candidate of candidates) {
    const isOfficial = /^official_v\d+$/.test(candidate.group ?? "");
    if (params.isPreReveal && isOfficial) {
      continue; // No brand content before the reveal, in any slot.
    }
    const isCuratedMeme = /meme/i.test(candidate.group ?? "");
    const exemptFromScoreBar = isOfficial || isCuratedMeme || librarySlot === "reaction_meme";
    if (!exemptFromScoreBar && candidate.score < CLUELY_STOCK_MIN_SCORE) {
      continue;
    }
    const cached = await cacheDapitalLibraryClipUrl(candidate.clipId).catch(() => null);
    if (!cached || params.usedBrollUrls.has(cached.url)) {
      continue;
    }
    params.usedBrollUrls.add(cached.url);
    const startFrame = Math.max(0, Math.min(params.segment.durationInFrames - 1, startFrameForSlot(params.segment, params.slot)));
    const durationFrames = durationFramesForSlot(params.slot, params.segment, startFrame);
    return {
      url: cached.url,
      startFrame,
      endFrame: Math.min(params.segment.durationInFrames, startFrame + durationFrames),
      source: "manual",
      mediaType: cached.mediaType,
      sourceDurationSec: cached.durationSec,
      query: `cluely-library | ${librarySlot} | score:${candidate.score}`,
      title: `library: ${candidate.clipId}`,
      anchorPhrase: null,
      attributionSource: candidate.group === "official_v01" ? "cluely_official" : "cluely_library",
    };
  }
  return null;
}

async function brollForSegment(params: {
  inputProps: MainCompositionInputProps;
  segment: FrameSegment;
  beat?: BeatTimelineBeat;
  usedGeneratedCount: number;
  seed: string;
  usedBrollUrls: Set<string>;
  isPreReveal: boolean;
}): Promise<FrameBroll | null> {
  const text = params.beat?.spokenText || params.segment.text;
  let slot = slotForText(text, params.beat?.function, params.segment.speaker);
  if (params.isPreReveal && isProductSlot(slot)) {
    // No brand visuals before the first Cluely reveal — cover the line with
    // situational footage instead.
    slot = slot === "cta" ? "hook_pressure" : "meeting_call";
  }
  const startFrame = Math.max(0, Math.min(params.segment.durationInFrames - 1, startFrameForSlot(params.segment, slot)));
  const durationFrames = durationFramesForSlot(slot, params.segment, startFrame);
  if (durationFrames < 10) {
    return null;
  }

  const gallery = await galleryBrollForSegment({
    segment: params.segment,
    slot,
    text,
    usedBrollUrls: params.usedBrollUrls,
    isPreReveal: params.isPreReveal,
    seed: params.seed,
  });
  if (gallery) {
    return gallery;
  }

  if (isProductSlot(slot)) {
    return brandReferenceBroll(params.segment, slot);
  }

  const shouldGenerate = params.usedGeneratedCount < 8;
  const generatedUrl = shouldGenerate
    ? await generateCluelyAiBroll({
        slot,
        spokenText: text,
        context: contextForSegment(params.inputProps, params.segment),
        seed: `${params.seed}:${params.segment.lineNumber}:${slot}`,
      })
    : null;
  if (!generatedUrl) {
    return params.isPreReveal ? null : brandReferenceBroll(params.segment, slot);
  }
  return {
    url: generatedUrl,
    startFrame,
    endFrame: Math.min(params.segment.durationInFrames, startFrame + durationFrames),
    source: "generated",
    mediaType: "image",
    query: `cluely-ai | ${slot} | ${text.slice(0, 90)}`,
    title: `AI B-roll: Cluely ${slot.replace(/_/g, " ")}`,
    anchorPhrase: null,
    attributionSource: "openai_cluely_script_context",
  };
}

function shouldUseBroll(segment: FrameSegment, index: number): boolean {
  if (segment.durationInFrames < 24) return false;
  const text = segment.text.toLowerCase();
  if (index === 0) return true;
  return /\b(cluely|sales|call|interview|meeting|overlay|screen|share|price|deal|question|answer|panic|freeze|silence|comment|checklist|cta|closer|clutch|invisible)\b/i.test(text) ||
    segment.durationInFrames >= 84;
}

// Events must carry explicit assetPaths: SfxLayer can resolve by type, but
// the ffmpeg mux paths (manual-mux fallback + CLI pipeline) drop events
// without one, silencing these pops in muxed renders.
const CLUELY_SFX_ASSETS: Partial<Record<SfxEvent["type"], string>> = {
  card_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/01_tiny_accent_orig043.mp3",
  cta_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/03_tiny_accent_orig059.mp3",
};

function buildCluelyBrollSfxEvents(segments: FrameSegment[], fps: number): SfxEvent[] {
  const events: SfxEvent[] = [];
  let cursor = 0;
  let lastFrame = -999;
  for (const segment of segments) {
    const brolls = segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : [];
    for (const broll of brolls) {
      const frame = cursor + broll.startFrame;
      if (frame - lastFrame < fps * 4.5) {
        continue;
      }
      const descriptor = `${broll.title ?? ""} ${broll.query ?? ""}`.toLowerCase();
      const isCta = /\bcta|comment|brand reference\b/.test(descriptor);
      const type = isCta ? ("cta_pop" as const) : ("card_pop" as const);
      events.push({
        frame,
        type,
        volume: isCta ? 0.22 : 0.18,
        assetPath: CLUELY_SFX_ASSETS[type],
        reason: `cluely_broll_in:${segment.lineNumber}:${broll.title ?? broll.query ?? "broll"}`,
      });
      lastFrame = frame;
    }
    cursor += segment.durationInFrames;
  }
  return events.slice(0, 14);
}

export async function applyCluelyExclusiveBrollToFrameProps(
  inputProps: MainCompositionInputProps,
): Promise<MainCompositionInputProps> {
  if (inputProps.companyId !== "cluely" || !inputProps.beatTimeline) {
    return inputProps;
  }

  const beatsByLine = new Map<number, BeatTimelineBeat[]>();
  for (const beat of inputProps.beatTimeline.beats) {
    const list = beatsByLine.get(beat.lineNumber) ?? [];
    list.push(beat);
    beatsByLine.set(beat.lineNumber, list);
  }

  const seed = seedFromInputProps(inputProps);
  let generatedCount = 0;
  const usedBrollUrls = new Set<string>();
  // The reveal never lands on the opening segment: brand content in the
  // first second reads as an ad and kills the hook (operator feedback).
  const revealIndex = inputProps.segments.findIndex(
    (segment, index) => index >= 1 && /\bcluely\b/i.test(segment.text),
  );
  const isPreReveal = (index: number): boolean =>
    revealIndex >= 1 ? index < revealIndex : index === 0;
  let hasUsedRevealAd = false;
  const segments: FrameSegment[] = [];
  for (let index = 0; index < inputProps.segments.length; index += 1) {
    const segment = inputProps.segments[index];
    const beats = beatsByLine.get(segment.lineNumber)?.sort((left, right) => left.startSec - right.startSec) ?? [];
    if (!shouldUseBroll(segment, index)) {
      segments.push({
        ...segment,
        broll: null,
        brolls: [],
      });
      continue;
    }
    // The first Cluely mention plays the official launch ad — the brand's
    // first appearance must be the polished promo (same rule as dapital).
    if (!hasUsedRevealAd && revealIndex >= 1 && index === revealIndex) {
      const ad = await cacheDapitalLibraryClipUrl("cluely_official_launch_ad").catch(() => null);
      if (ad && !usedBrollUrls.has(ad.url)) {
        hasUsedRevealAd = true;
        usedBrollUrls.add(ad.url);
        const startFrame = Math.max(0, wordFrameForAnchor(segment, /\bcluely\b/i));
        const endFrame = Math.min(segment.durationInFrames, startFrame + durationFramesForSlot("product_bridge", segment, startFrame));
        const revealBroll: FrameBroll = {
          url: ad.url,
          startFrame,
          endFrame,
          sourceDurationSec: ad.durationSec,
          source: "manual",
          mediaType: ad.mediaType,
          query: "cluely-official-library | first product reveal ad",
          title: "official Cluely launch ad (first reveal)",
          anchorPhrase: null,
          attributionSource: "cluely_official",
        };
        const extended = extendBrollToSegment(revealBroll, segment);
        segments.push({ ...segment, broll: extended, brolls: [extended] });
        continue;
      }
    }
    const beat = beats.find((item) => item.evidenceCard.type !== "none") ?? beats[0];
    const brollRaw = await brollForSegment({
      inputProps,
      segment,
      beat,
      usedGeneratedCount: generatedCount,
      seed,
      usedBrollUrls,
      isPreReveal: isPreReveal(index),
    });
    if (brollRaw?.source === "generated") {
      generatedCount += 1;
    }
    const broll = brollRaw ? extendBrollToSegment(brollRaw, segment) : null;
    segments.push({
      ...segment,
      broll,
      brolls: broll ? [broll] : [],
    });
  }

  const brollSfx = buildCluelyBrollSfxEvents(segments, inputProps.fps ?? 30);
  return {
    ...inputProps,
    segments,
    sfxEvents: capSfxEventDensity(
      [...(inputProps.sfxEvents ?? []), ...brollSfx],
      inputProps.fps ?? 30,
    ),
  };
}
