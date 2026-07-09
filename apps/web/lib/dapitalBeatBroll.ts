import "server-only";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getCompanyConfig } from "@/config/brand";
import { capSfxEventDensity } from "@/lib/beatTimeline";
import { cacheToDisk } from "@/lib/_node/mediaDownload";
import { resolveBrollsForSegment } from "@/lib/broll";
import { resolveDapitalLibraryBroll, type DapitalLibrarySlot } from "@/lib/dapitalBrollLibrary";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import { validateLocalImageFile } from "@/lib/localImageDecode";
import { generateImageWithOpenAI, generateImageWithOpenAIReferences, type ImageReferenceInput } from "@/lib/openai";
import { deliveredDurationSec, generateBrollVideoFromImage } from "@/lib/_node/videoGenClient";
import type {
  BeatTimelineBeat,
  FrameCaptionGroup,
  FrameBroll,
  FrameSegment,
  MainCompositionInputProps,
  PlannedBroll,
  PlannedSegment,
  SfxEvent,
} from "@/lib/types";

function hashValue(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

const DAPITAL_BROLL_SFX_ASSETS: Record<SfxEvent["type"], string> = {
  card_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/01_tiny_accent_orig043.mp3",
  hit: "assets/sfx/kxKCRaAEwAY/01_impacts_landings/08_impact_landing_orig055.mp3",
  whoosh: "assets/sfx/kxKCRaAEwAY/02_whoosh_speed_transitions/01_whoosh_sweep_orig012.mp3",
  impact: "assets/sfx/kxKCRaAEwAY/06_cinematic_booms/02_cinematic_boom_orig033.mp3",
  cta_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/04_tiny_accent_orig015.mp3",
  transition_pop: "assets/sfx/transition-pop.mp3",
};

const DAPITAL_STORYBOARD_ASSETS = {
  marketMeme: "/generated/broll/dapital-dapital_user_meme_a4186206c041-9208d01b5b.mp4",
  authorityNyse: "/generated/broll/dapital-dapital_authority_bill_ackman_nyse_crop_01-c00aec02ce.mp4",
  officialBetaAd: "/generated/broll/dapital-dapital_clip_63975bb3af49-8467a3738b.mp4",
  officialAdIntro: "/generated/broll/dapital-dapital_clip_9cd211d842be-c7b70e3738.mp4",
  productHoldings: "/generated/broll/dapital-dapital_drive_app_holdings_perps_210358-a53c1709bb.mp4",
  productMain: "/generated/broll/dapital-dapital_drive_app_main_perps_cash_210358-d8bc67a9e0.mp4",
  productStaticAccount: "/generated/broll/dapital-dapital_drive_app_static_account_holdings_000020-2f8a26f63d.mp4",
  brandLoop: "/generated/broll/dapital-dapital_drive_brand_office_loop-2830197c9c.mp4",
  stewieReaction: "/generated/broll/dapital-dapital_family_guy_stewie_stewie-93a20c351b.mp4",
  aiDeadLastInfoChain: "/generated/broll/dapital-ai-dead-last-info-chain-v01.png",
  aiPrivateChatSignal: "/generated/broll/dapital-ai-private-chat-signal-v01.png",
  aiTimelineTooLate: "/generated/broll/dapital-ai-timeline-too-late-v01.png",
  aiCleanTheSheets: "/generated/broll/dapital-ai-clean-the-sheets-v01.png",
  aiStewieKoreanStruggle: "/generated/broll/dapital-ai-stewie-korean-struggle-v01.png",
  aiRealPrivateSignalDesk: "/generated/broll/dapital-ai-real-private-signal-desk-v01.png",
  aiRealTimelineTooLate: "/generated/broll/dapital-ai-real-timeline-too-late-v01.png",
  aiRealRiskControls: "/generated/broll/dapital-ai-real-risk-controls-v01.png",
  aiReadableRiskControls: "/generated/broll/dapital-ai-readable-risk-controls-v01.png",
} as const;

const DAPITAL_AI_REFERENCE_FILES = [
  ["assets", "dapital", "Logo_Light.png"],
  ["assets", "brand-reference", "dapital", "homepage-feed-focus-tight.png"],
] as const;

type StoryboardBroll = {
  url: string;
  source: FrameBroll["source"];
  mediaType: FrameBroll["mediaType"];
  title: string;
  query: string;
  anchor: RegExp;
  durationFrames: number;
};

type AiStoryboardSpec = {
  title: string;
  query: string;
  anchor: RegExp;
  durationFrames: number;
  assetUrl?: string;
  prompt: string;
  dynamic?: boolean;
};

/**
 * Product/brand visuals must not appear before the narrative introduces
 * Dapital (SOP: tension before product; operator-reported bug: watchlist UI
 * showed on the pre-reveal "language wall" line). Pre-reveal segments get
 * their product-ish slots downgraded and product assets filtered out.
 */
const PRE_REVEAL_BLOCKED_STORYBOARD_URLS = new Set<string>([
  DAPITAL_STORYBOARD_ASSETS.officialBetaAd,
  DAPITAL_STORYBOARD_ASSETS.officialAdIntro,
  DAPITAL_STORYBOARD_ASSETS.productHoldings,
  DAPITAL_STORYBOARD_ASSETS.productMain,
  DAPITAL_STORYBOARD_ASSETS.productStaticAccount,
  DAPITAL_STORYBOARD_ASSETS.brandLoop,
]);

function firstDapitalRevealLine(segments: FrameSegment[]): number {
  // Skip the opening hook: a brand reveal in the first second reads as an ad and
  // kills the hook (operator rule), and the official ad was firing there whenever
  // the hook merely name-dropped Dapital. The reveal lands on the first line
  // AFTER the hook that actually says "dapital" — the genuine product moment.
  for (let index = 1; index < segments.length; index += 1) {
    if (/\bdapital\b/i.test(segments[index].text)) {
      return segments[index].lineNumber;
    }
  }
  return -1;
}

function filterPreRevealBrolls(brolls: FrameBroll[]): FrameBroll[] {
  return brolls.filter(
    (broll) =>
      !PRE_REVEAL_BLOCKED_STORYBOARD_URLS.has(broll.url) &&
      !isOfficialDapitalProductBroll(broll),
  );
}

function slotForBeat(beat: BeatTimelineBeat): DapitalLibrarySlot {
  const text = beat.spokenText.toLowerCase();
  if (beat.function === "hook") return "hook_graphic";
  if (beat.function === "cta") return "cta_card";
  if (/\bdapital\b|\bfeed\b|\branked\b|\bsignals\b|\bapp\b/.test(text)) {
    return "product_bridge";
  }
  if (beat.function === "verdict" || beat.function === "limitation") {
    return "concept_visual";
  }
  if (beat.speaker.toLowerCase() === "stewie" && /\bcooked|over|bro|bet|tweet\b/.test(text)) {
    return "reaction_meme";
  }
  if (/\bkorean|chinese|vietnamese|telegram|translated|timeline|market|5x|hours?\b/.test(text)) {
    return "proof_source";
  }
  return "concept_visual";
}

function visualTypeForSlot(slot: DapitalLibrarySlot): PlannedBroll["visualType"] {
  if (slot === "reaction_meme") return "reaction_meme";
  if (slot === "product_bridge") return "company_visual";
  if (slot === "cta_card") return "playbook_visual";
  if (slot === "proof_source") return "proof";
  if (slot === "hook_graphic") return "source_receipt";
  return "data_visual";
}

function firstMatchingBeat(
  beats: BeatTimelineBeat[],
  selected: Set<string>,
  predicate: (beat: BeatTimelineBeat) => boolean,
): BeatTimelineBeat | undefined {
  return beats.find((beat) => !selected.has(beat.id) && predicate(beat));
}

function selectKeyBrollBeats(beats: BeatTimelineBeat[]): Set<string> {
  return new Set([...beats]
    .filter((beat) => beat.evidenceCard.type !== "none")
    .sort((left, right) => left.startSec - right.startSec)
    .map((beat) => beat.id));
}

function displayFramesForSlot(slot: DapitalLibrarySlot, segmentFrames: number, startFrame: number): number {
  const targetFrames =
    slot === "product_bridge" ? 132 :
    slot === "proof_source" ? 118 :
    slot === "hook_graphic" ? 92 :
    slot === "cta_card" ? 150 :
    96;
  return Math.max(42, Math.min(targetFrames, segmentFrames - startFrame));
}

function maxBrollsForSegment(segment: FrameSegment): number {
  if (/\bcomment trade|hop on|comment alpha|cta\b/i.test(segment.text)) return 1;
  if (/\bdapital\b|\branked\b|\bfeed\b|\bsignals\b|\blanguage wall\b/i.test(segment.text)) return 3;
  if (/\bkorean|chinese|vietnamese|telegram|translated|timeline|lag|hours|guaranteed|stops?|leverage/i.test(segment.text)) return 2;
  if (/\bdead last|info chain|tweet|cooked|5x|exit liquidity\b/i.test(segment.text)) return 2;
  return 1;
}

function wordFrameForAnchor(segment: FrameSegment, anchor: RegExp): number {
  const word = segment.words.find((item) => anchor.test(item.text));
  return word?.startFrame ?? 0;
}

function variantSeedFromInputProps(inputProps: MainCompositionInputProps): string {
  const audioSeed = inputProps.segments
    .map((segment) => segment.audioUrl)
    .filter(Boolean)
    .join("|");
  return hashValue(audioSeed || inputProps.segments.map((segment) => segment.text).join("|")).slice(0, 10);
}

const DAPITAL_CTA_CLIP_IDS = [
  "dapital_drive_brand_office_loop",
  "dapital_drive_banner_2",
  "dapital_drive_bull_1",
  "dapital_drive_bull_2",
] as const;

function isDapitalCtaSegment(segment: FrameSegment): boolean {
  return /\bcomment trade|hop on|comment alpha|best way\b/i.test(segment.text);
}

function ctaClipIdForSeed(seed: string): string {
  const value = Number.parseInt(hashValue(seed).slice(0, 8), 16);
  return DAPITAL_CTA_CLIP_IDS[value % DAPITAL_CTA_CLIP_IDS.length];
}

function scriptContextForSegment(inputProps: MainCompositionInputProps, segment: FrameSegment): string {
  const index = inputProps.segments.findIndex((item) => item.id === segment.id);
  const start = Math.max(0, index - 2);
  const end = Math.min(inputProps.segments.length, index + 3);
  return inputProps.segments
    .slice(start, end)
    .map((item) => `${item.speaker}: ${item.text}`)
    .join("\n")
    .slice(0, 1200);
}

function isTestRuntime(): boolean {
  return process.env.NODE_ENV === "test" ||
    process.env.npm_lifecycle_event === "test" ||
    process.env.NODE_TEST_CONTEXT === "child-v8";
}

const DAPITAL_EXACT_EVIDENCE_RE =
  /\b(?:sol|doge|btc|eth|ipo|fed|fomc|cpi|nasdaq|nyse|pre[-\s]?market|after[-\s]?hours|timestamp|stamped|entry|exit|long|short|position|trade card|receipt|pnl|p&l|bell|confetti|headline|earnings|listing)\b/i;
const DAPITAL_TICKER_MOVE_RE =
  /\b[A-Z]{2,5}\b.{0,36}\b(?:up|down|popped|dropped|ripped|dumped|ran|moved|printed|hit|went|spiked|fell)\b.{0,24}(?:[+-]?\d+(?:\.\d+)?%|\d+\s*x)\b/i;
const DAPITAL_NUMERIC_MARKET_RE =
  /(?:[+-]?\d+(?:\.\d+)?%|\b\d+\s*x\b|\b\d+\s*h\b|\b\d+\s*(?:hours?|hrs?)\b)/i;

export function dapitalNeedsReadableEvidencePanel(text: string): boolean {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  return (
    DAPITAL_TICKER_MOVE_RE.test(normalized) ||
    (DAPITAL_EXACT_EVIDENCE_RE.test(normalized) && DAPITAL_NUMERIC_MARKET_RE.test(normalized)) ||
    /\b(?:opening bell|ipo bell|confetti|fed|fomc|trade receipt|timestamped|stamped|verified trader|entry\/exit|entry and exit)\b/i.test(normalized)
  );
}

function evidenceTokensForPrompt(text: string): string {
  const matches = text.match(/\b[A-Z]{2,5}\b|[+-]?\d+(?:\.\d+)?%|\b\d+\s*x\b|\b\d+\s*h\b|\b\d+\s*(?:hours?|hrs?)\b|\b(?:Fed|FOMC|IPO|SOL|DOGE|BTC|ETH|entry|exit|long|short|timestamp|stamped|bell|confetti)\b/gi) ?? [];
  return Array.from(new Set(matches.map((item) => item.trim()).filter(Boolean))).slice(0, 10).join(", ");
}

function dapitalAiLabel(kind: "concept" | "evidence" | "hybrid", label: string): string {
  const prefix =
    kind === "evidence" ? "AI generated evidence" :
    kind === "hybrid" ? "AI generated evidence scene" :
    "AI generated concept";
  return `${prefix}: ${label}`;
}

function dapitalCleanBrollText(value: string): string {
  return value
    .replace(/\bAI storyboard:\s*/gi, "AI generated: ")
    .replace(/\bstoryboard:\s*/gi, "")
    .replace(/\bai-storyboard\b/gi, "ai-generated")
    .replace(/\bstoryboard\b/gi, "visual")
    .replace(/\s+\|\s+/g, " | ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function encodeDapitalCardBroll(payload: {
  kind: "source_receipt" | "playbook_card";
  eyebrow: string;
  title: string;
  lines: string[];
}): string {
  return `card://${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

function dapitalNeedsDeterministicProofCard(text: string): boolean {
  return /\b(?:receipt|timestamps?|no timestamp|no trade|verified|profile|entry|exit|position|pnl|p&l|trade card|chart|group chat|text|badge|badges|confetti|streak|streaks|trade count|leaderboard|ranked|ranks|profit|posts drive real trades|paid when|likes pay nothing|counts your taps|counts your money)\b/i
    .test(text);
}

function shortProofLine(value: string): string {
  const cleaned = value
    .replace(/\s+/g, " ")
    .replace(/[“”"]/g, "")
    .trim()
    .replace(/[.!?]+$/g, "");
  return cleaned.length > 44 ? `${cleaned.slice(0, 41).trim()}...` : cleaned;
}

function dapitalProofCardPayload(text: string): {
  kind: "source_receipt";
  eyebrow: string;
  title: string;
  lines: string[];
} {
  const normalized = text.replace(/\s+/g, " ").trim();
  const lower = normalized.toLowerCase();
  if (/\bgroup chat|text\b/.test(lower) && /\b(?:400|trades?|badge)\b/.test(lower)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "GROUP CHAT RECEIPT",
      lines: ["400 trades this month", "Badge does not prove profit", "Read 11:58 PM"],
    };
  }
  if (/\bleaderboard|ranked|ranks|profit|pnl|p&l|verified traders?\b/i.test(normalized)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "VERIFIED PNL FEED",
      lines: ["Ranked by actual PnL", "Positions are timestamped", "Profit beats loud posts"],
    };
  }
  if (/\bconfetti|streak|badge|trade count|gamif/i.test(normalized)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "GAMIFICATION TRAP",
      lines: ["Confetti", "Streak counters", "More trades does not mean profit"],
    };
  }
  if (/\bpaid when|posts drive real trades|likes pay nothing|payout|monetization\b/i.test(normalized)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "POSTS THAT PAY",
      lines: ["Real trades drive payouts", "Likes pay nothing", "Performance decides rewards"],
    };
  }
  if (/\bcounts your taps|counts your money|tap count|money\b/i.test(normalized)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "TAPS VS MONEY",
      lines: ["Other apps count taps", "Dapital counts PnL", "Money beats badges"],
    };
  }
  if (/\breceipt\b/.test(lower) && /\bchart\b/.test(lower)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "RECEIPT CHECK",
      lines: ["Timestamp required", "Entry must match chart", "No receipt = no trade"],
    };
  }
  if (/\bno timestamp\b|\bno trade\b|\btimestamp/i.test(normalized)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "TIMESTAMP TEST",
      lines: ["Timestamp visible", "Entry and exit logged", "Chart alone is not proof"],
    };
  }
  if (/\bverified|profile\b/i.test(normalized)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "VERIFIED TRADER",
      lines: ["Profile verified", "Posts entries first", "History beats hype"],
    };
  }
  if (/\bentry|exit|position|pnl|p&l|trade card\b/i.test(normalized)) {
    return {
      kind: "source_receipt",
      eyebrow: "DAPITAL PROOF",
      title: "TRADE RECEIPT",
      lines: ["Entry", "Exit", "PnL and timestamp"],
    };
  }
  return {
    kind: "source_receipt",
    eyebrow: "DAPITAL PROOF",
    title: "PROOF PANEL",
    lines: ["Check the timestamp", "Match the claim", shortProofLine(normalized)],
  };
}

function localBeatFramesForSegment(segment: FrameSegment, beats: BeatTimelineBeat[], beat: BeatTimelineBeat): {
  startFrame: number;
  durationFrames: number;
} {
  const sorted = [...beats].sort((left, right) => left.startSec - right.startSec);
  const totalBeatSec = sorted.reduce((sum, item) => sum + item.durationSec, 0) || sorted.length || 1;
  let cursorFrame = 0;
  for (let index = 0; index < sorted.length; index++) {
    const current = sorted[index];
    const remainingFrames = Math.max(18, segment.durationInFrames - cursorFrame);
    const proportionalFrames = Math.round((segment.durationInFrames * current.durationSec) / totalBeatSec);
    const durationFrames = index === sorted.length - 1
      ? remainingFrames
      : Math.max(18, Math.min(remainingFrames, proportionalFrames));
    if (current.id === beat.id) {
      return {
        startFrame: cursorFrame,
        durationFrames,
      };
    }
    cursorFrame = Math.min(segment.durationInFrames, cursorFrame + durationFrames);
  }
  return {
    startFrame: 0,
    durationFrames: Math.max(18, segment.durationInFrames),
  };
}

function placeholderBrollForBeat(
  segment: FrameSegment,
  beats: BeatTimelineBeat[],
  beat: BeatTimelineBeat,
  slot: DapitalLibrarySlot,
): FrameBroll {
  const layout = localBeatFramesForSegment(segment, beats, beat);
  const startFrame = Math.max(0, Math.min(segment.durationInFrames - 1, layout.startFrame));
  return {
    url: `card://dapital-placeholder/${beat.id}`,
    startFrame,
    endFrame: Math.min(
      segment.durationInFrames,
      startFrame + displayFramesForSlot(slot, segment.durationInFrames, startFrame),
    ),
    sourceDurationSec: beat.durationSec,
    source: "generated",
    mediaType: "image",
    query: beat.evidenceCard.type,
    title: beat.evidenceCard.title,
    anchorPhrase: beat.captionKeywords.join(" "),
    attributionSource: "beat_timeline_placeholder",
  };
}

function deterministicProofCardForSegment(
  segment: FrameSegment,
  seedText: string,
  startFrame = 0,
): FrameBroll {
  const payload = dapitalProofCardPayload(seedText);
  const safeStartFrame = Math.max(0, Math.min(segment.durationInFrames - 1, startFrame));
  return {
    url: encodeDapitalCardBroll(payload),
    startFrame: safeStartFrame,
    endFrame: Math.min(
      segment.durationInFrames,
      safeStartFrame + displayFramesForSlot("proof_source", segment.durationInFrames, safeStartFrame),
    ),
    sourceDurationSec: undefined,
    source: "generated",
    mediaType: "image",
    query: `dapital-deterministic-proof-card | ${seedText.slice(0, 90)}`,
    title: payload.title,
    anchorPhrase: payload.lines.join(" "),
    attributionSource: "dapital_deterministic_evidence_card",
  };
}

// Kept intentionally simple (operator rule): give the model the line plus
// nearby context and let it decide the visual — a pile of fixed constraints
// produced worse, samey images than a plain creative brief.
function dynamicDapitalPrompt(params: {
  segment: FrameSegment;
  scriptContext: string;
  slot: DapitalLibrarySlot;
  forceEvidence?: boolean;
}): string {
  const text = params.segment.text.replace(/\s+/g, " ").trim();
  const evidenceMode = params.forceEvidence || dapitalNeedsReadableEvidencePanel(text);
  if (evidenceMode) {
    const tokens = evidenceTokensForPrompt(text);
    return [
      "Create a realistic 16:9 B-roll image for this TikTok script moment.",
      "This is an evidence-adjacent visual, but the image model must NOT render readable text.",
      "",
      "Script line:",
      `"${text}"`,
      "",
      "Evidence tokens for visual context only; do not draw these tokens as text:",
      tokens || text.slice(0, 120),
      "",
      "Surrounding lines:",
      params.scriptContext,
      "",
      "Visual direction:",
      "Make the main subject match the line literally. If the line names market moves, show a clean phone/tablet/desk scene with BLANK panels, colored rows, chart shapes, timestamps represented by abstract blocks, and clear negative space where the app can overlay readable text later.",
      "Use the provided Dapital logo/reference only for brand visual language. If a logo appears, it must match the reference; otherwise use no logo.",
      "Strictly no readable text, letters, numbers, ticker symbols, fake UI copy, fake PnL, fake charts with labels, screenshots, watermarks, or placeholder words.",
    ].join("\n");
  }
  return [
    "Create a realistic 16:9 B-roll image for this TikTok script moment.",
    "",
    "Script line:",
    `"${text}"`,
    "",
    "Surrounding lines:",
    params.scriptContext,
    "",
    "Context:",
    "This clip runs in a trading-education short, but DEPICT THE SPECIFIC SCENE THE LINE DESCRIBES — not a generic trading desk.",
    // The gate repeatedly flags hook images that default to a trader-at-a-desk
    // or a stock chart instead of the scene the line actually paints. Lead
    // with the literal scene; only show charts/UI when the line is about them.
    "If the line names a concrete place, object, or action — a security camera over a desk, a courtroom exhibit, a poker dealer's cut card, a gym barbell, a Thanksgiving toast, a blank phone with no readable UI, a package on a doorstep — RENDER THAT SCENE literally, photoreal and cinematic, as the main subject. Do NOT fall back to a person at a desk with charts unless the line is literally about that.",
    "Use the provided Dapital logo/reference only for brand visual language. If a logo appears, it must match the reference; otherwise use no logo.",
    "Strictly no readable text, letters, numbers, ticker symbols, fake UI copy, fake PnL, fake charts with labels, screenshots, watermarks, or placeholder words.",
  ].join("\n");
}

type DynamicAiBrollResult = {
  url: string;
  mediaType: "image" | "video";
  sourceDurationSec?: number;
};

type DynamicAiBudget = {
  used: number;
  max: number;
};

function hasDynamicAiBudget(budget: DynamicAiBudget): boolean {
  return budget.used < budget.max;
}

function noteDynamicAiBrollUsed(budget: DynamicAiBudget): void {
  budget.used += 1;
}

/** Animation is on by default (operator request 2026-07-05: stop shipping
 * static AI stills when the video model is connected); env kill-switch. */
function aiVideoBrollEnabled(): boolean {
  return !["0", "false", "off", "no"].includes(
    (process.env.DAPITAL_AI_VIDEO_BROLL ?? "1").trim().toLowerCase(),
  );
}

function positiveEnvNumber(name: string, fallback: number, min: number): number {
  const parsed = Number(process.env[name] ?? fallback);
  return Number.isFinite(parsed) ? Math.max(min, parsed) : fallback;
}

const DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_MS = positiveEnvNumber(
  "DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_MS",
  165_000,
  5_000,
);
const DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_THRESHOLD = positiveEnvNumber(
  "DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_THRESHOLD",
  2,
  1,
);
const DAPITAL_DYNAMIC_AI_BROLL_COOLDOWN_MS = positiveEnvNumber(
  "DAPITAL_DYNAMIC_AI_BROLL_COOLDOWN_MS",
  3 * 60_000,
  15_000,
);

let consecutiveDynamicAiBrollTimeouts = 0;
let dynamicAiBrollCooldownUntil = 0;
let dapitalAiReferenceCache: ImageReferenceInput[] | null = null;

function maxDynamicAiBrollsPerRender(totalCandidateSlots: number): number {
  const hardMax = positiveEnvNumber("DAPITAL_AI_BROLL_MAX_PER_RENDER", 6, 0);
  const ratio = Math.min(
    1,
    Math.max(0, Number(process.env.DAPITAL_AI_BROLL_MAX_RATIO ?? 0.35) || 0.35),
  );
  return Math.min(hardMax, Math.floor(Math.max(1, totalCandidateSlots) * ratio));
}

async function dapitalAiReferenceImages(): Promise<ImageReferenceInput[]> {
  if (dapitalAiReferenceCache) {
    return dapitalAiReferenceCache;
  }
  const images: ImageReferenceInput[] = [];
  for (const parts of DAPITAL_AI_REFERENCE_FILES) {
    const filePath = path.join(process.cwd(), "public", ...parts);
    try {
      images.push({
        bytes: await readFile(filePath),
        mimeType: "image/png",
        filename: parts[parts.length - 1] ?? "dapital-reference.png",
      });
    } catch (error) {
      console.warn(
        "[dapitalBeatBroll] Dapital AI reference image missing:",
        filePath,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  dapitalAiReferenceCache = images;
  return images;
}

function dynamicAiBrollCircuitOpen(): boolean {
  return Date.now() < dynamicAiBrollCooldownUntil;
}

function noteDynamicAiBrollSuccess(): void {
  consecutiveDynamicAiBrollTimeouts = 0;
}

function noteDynamicAiBrollTimeout(label: string): void {
  consecutiveDynamicAiBrollTimeouts += 1;
  if (consecutiveDynamicAiBrollTimeouts >= DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_THRESHOLD) {
    dynamicAiBrollCooldownUntil = Date.now() + DAPITAL_DYNAMIC_AI_BROLL_COOLDOWN_MS;
    console.warn(
      `[dapitalBeatBroll] dynamic AI b-roll relay degraded after ${consecutiveDynamicAiBrollTimeouts} timeouts (${label}); ` +
        `skipping dynamic AI for ${Math.round(DAPITAL_DYNAMIC_AI_BROLL_COOLDOWN_MS / 1000)}s and using library b-roll`,
    );
  }
}

function isDynamicAiBrollTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    /\b(timeout|timed out|abort|aborted|operation was aborted|saturat|overload|429|socket|terminated)\b/i.test(error.message)
  );
}

async function withDynamicAiBrollTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(
        new Error(
          `${label} timed out after ${Math.round(DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_MS / 1000)}s`,
        ),
      );
    }, DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_MS);
    timeout.unref?.();
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** Motion brief for animating a storyboard still — the still already carries
 * the composition, so the video prompt only directs movement. */
function storyboardMotionPrompt(spec: AiStoryboardSpec): string {
  return [
    "Animate this scene with subtle, realistic cinematic motion: gentle camera push-in or drift,",
    "screen elements and charts moving naturally, ambient life (blinking UI, flowing tickers, people shifting).",
    "Keep every readable element stable and legible. No scene change, no new text.",
    `Scene context: ${dapitalCleanBrollText(spec.title)}`,
  ].join(" ");
}

async function generateDynamicDapitalAiBroll(spec: AiStoryboardSpec, seed: string): Promise<DynamicAiBrollResult | null> {
  // Guard before the disk-cache check so test runs behave the same on every
  // machine and can never reach the paid OpenAI image endpoint.
  if (isTestRuntime()) {
    return null;
  }
  const prompt = `${spec.prompt}\nUnique render seed: ${seed}`;
  const baseName = `dapital-ai-${hashValue(`${seed}:${spec.query}:${spec.prompt}`).slice(0, 16)}`;
  const filename = `${baseName}.png`;
  const filePath = path.join(GENERATED_BROLL_DIR, filename);
  const videoFilename = `${baseName}-motion.mp4`;
  const videoPath = path.join(GENERATED_BROLL_DIR, videoFilename);
  const animatedSec = deliveredDurationSec(undefined, 5);

  const animateCached = async (): Promise<DynamicAiBrollResult | null> => {
    if (!aiVideoBrollEnabled()) return null;
    try {
      const { readFile, stat } = await import("node:fs/promises");
      try {
        if ((await stat(videoPath)).size > 50_000) {
          return { url: generatedAssetUrl("broll", videoFilename), mediaType: "video", sourceDurationSec: animatedSec };
        }
      } catch {
      }
      const stillBytes = await readFile(filePath);
      const clip = await generateBrollVideoFromImage({
        imageBytes: stillBytes,
        prompt: storyboardMotionPrompt(spec),
        durationSec: 5,
      });
      await cacheToDisk({ bytes: clip, dir: GENERATED_BROLL_DIR, filename: videoFilename });
      return { url: generatedAssetUrl("broll", videoFilename), mediaType: "video", sourceDurationSec: animatedSec };
    } catch (error) {
      console.warn(
        "[dapitalBeatBroll] image-to-video animation failed; keeping the still:",
        error instanceof Error ? error.message : String(error),
      );
      return null;
    }
  };

  try {
    const existingOk = await validateLocalImageFile(filePath);
    if (existingOk !== false) {
      const animated = await animateCached();
      if (animated) return animated;
      return { url: generatedAssetUrl("broll", filename), mediaType: "image" };
    }
  } catch {
  }

  try {
    const referenceImages = await dapitalAiReferenceImages();
    const bytes = referenceImages.length > 0
      ? await generateImageWithOpenAIReferences({ prompt, images: referenceImages })
      : await generateImageWithOpenAI(prompt, { size: "1536x1024" });
    await cacheToDisk({ bytes, dir: GENERATED_BROLL_DIR, filename });
    const decodeOk = await validateLocalImageFile(filePath);
    if (decodeOk === false) {
      return null;
    }
    const animated = await animateCached();
    if (animated) return animated;
    return { url: generatedAssetUrl("broll", filename), mediaType: "image" };
  } catch (error) {
    console.warn(
      "[dapitalBeatBroll] Dynamic AI B-roll generation failed:",
      error instanceof Error ? error.message : String(error),
    );
    if (isDynamicAiBrollTimeout(error)) {
      throw error;
    }
    return null;
  }
}

async function generateDynamicDapitalAiBrollGuarded(
  spec: AiStoryboardSpec,
  seed: string,
  label: string,
): Promise<DynamicAiBrollResult | null> {
  if (isTestRuntime()) {
    return null;
  }
  if (dynamicAiBrollCircuitOpen()) {
    console.warn(
      `[dapitalBeatBroll] dynamic AI b-roll circuit open; using library fallback for ${label}`,
    );
    return null;
  }
  try {
    const result = await withDynamicAiBrollTimeout(
      generateDynamicDapitalAiBroll(spec, seed),
      `Dapital dynamic AI b-roll (${label})`,
    );
    if (result) {
      noteDynamicAiBrollSuccess();
    }
    return result;
  } catch (error) {
    if (isDynamicAiBrollTimeout(error)) {
      noteDynamicAiBrollTimeout(label);
    }
    console.warn(
      `[dapitalBeatBroll] dynamic AI b-roll skipped for ${label}; using library fallback:`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

function storyboardBrollsForSegment(segment: FrameSegment): FrameBroll[] {
  const text = segment.text.toLowerCase();
  const specs: StoryboardBroll[] =
    /\bdead last|info chain|blows up\b/.test(text)
      ? [
          {
            url: DAPITAL_STORYBOARD_ASSETS.aiDeadLastInfoChain,
            source: "generated",
            mediaType: "image",
            title: dapitalAiLabel("concept", "dead last in the info chain"),
            query: "ai-generated | dead last info chain",
            anchor: /\bdead|last|chain/i,
            durationFrames: 96,
          },
        ]
      : /\bdon't speak korean|over for me\b/.test(text)
        ? [
            {
              url: DAPITAL_STORYBOARD_ASSETS.aiStewieKoreanStruggle,
              source: "generated",
              mediaType: "image",
              title: dapitalAiLabel("concept", "Stewie struggle speaking Korean"),
              query: "ai-generated | Stewie struggle speaking Korean",
              anchor: /\bkorean|over/i,
              durationFrames: 96,
            },
          ]
        : /\balready 5x|5x'd|why am i this cooked\b/.test(text)
      ? [
          {
            url: DAPITAL_STORYBOARD_ASSETS.marketMeme,
            source: "manual",
            mediaType: "video",
            title: "market already moved meme",
            query: "approved visual | already 5x | real market meme",
            anchor: /\b5x/i,
            durationFrames: 104,
          },
          {
            url: DAPITAL_STORYBOARD_ASSETS.stewieReaction,
            source: "manual",
            mediaType: "video",
            title: "cooked panic reaction",
            query: "approved visual | cooked panic reaction",
            anchor: /\bcooked/i,
            durationFrames: 58,
          },
        ]
        : /\bpeople tweet\b/.test(text)
          ? []
          : /\bkorean|chinese|vietnamese|telegrams|translated\b/.test(text)
            ? []
            : /\btimeline\b/.test(text)
              ? [
                  {
                    url: DAPITAL_STORYBOARD_ASSETS.aiRealTimelineTooLate,
                    source: "generated",
                    mediaType: "image",
                    title: dapitalAiLabel("concept", "realistic timeline gets the move too late"),
                    query: "ai-generated | realistic timeline too late",
                    anchor: /\btimeline|hits/i,
                    durationFrames: 86,
                  },
                ]
              : /\blag|hours|market's already|move's basically done\b/.test(text)
                ? [
                    {
                      url: DAPITAL_STORYBOARD_ASSETS.aiCleanTheSheets,
                      source: "generated",
                      mediaType: "image",
                      title: dapitalAiLabel("concept", "market already had its fun"),
                      query: "ai-generated | market already had its fun clean sheets",
                      anchor: /\blag|hours|market/i,
                      durationFrames: 104,
                    },
                  ]
                : /\bdapital does|pulls trading signals|ranked|language wall|feed\b/.test(text)
                    ? [
                        {
                          url: DAPITAL_STORYBOARD_ASSETS.officialAdIntro,
                          source: "manual",
                          mediaType: "video",
                          title: "official Dapital app ad",
                          query: "official Dapital ad | product reveal",
                          anchor: /\bdapital|pulls/i,
                          durationFrames: 118,
                        },
                        {
                          url: DAPITAL_STORYBOARD_ASSETS.productStaticAccount,
                          source: "manual",
                          mediaType: "video",
                          title: "clear Dapital account UI",
                          query: "official Dapital app UI | account holdings",
                          anchor: /\branked|printing|feed/i,
                          durationFrames: 118,
                        },
                      ]
                    : /\blast to first|bumps me|bet\b/.test(text)
                      ? [
                          {
                            url: DAPITAL_STORYBOARD_ASSETS.productMain,
                            source: "manual",
                            mediaType: "video",
                            title: "from last to first product payoff",
                            query: "Dapital main app UI | last to first payoff",
                            anchor: /\blast|first|bet/i,
                            durationFrames: 74,
                          },
                        ]
                      : /\bguaranteed|stops?|leverage|exit liquidity\b/.test(text)
                        ? [
                            {
                              url: DAPITAL_STORYBOARD_ASSETS.aiReadableRiskControls,
                              source: "generated",
                              mediaType: "image",
                              title: dapitalAiLabel("evidence", "readable risk controls"),
                              query: "ai-generated | readable risk controls stop loss",
                              anchor: /\bstops|leverage|guaranteed/i,
                              durationFrames: 82,
                            },
                            {
                              url: DAPITAL_STORYBOARD_ASSETS.aiRealRiskControls,
                              source: "generated",
                              mediaType: "image",
                              title: dapitalAiLabel("concept", "avoid exit liquidity"),
                              query: "ai-generated | realistic avoid exit liquidity",
                              anchor: /\bexit|liquidity/i,
                              durationFrames: 68,
                            },
                          ]
                        : /\bcomment trade|hop on\b/.test(text)
                          ? [
                              {
                                url: DAPITAL_STORYBOARD_ASSETS.brandLoop,
                                source: "manual",
                                mediaType: "video",
                                title: "official Dapital CTA",
                                query: "official Dapital brand CTA",
                                anchor: /\bcomment|trade|hop/i,
                                durationFrames: 64,
                              },
                            ]
                          : [];

  const brolls: FrameBroll[] = [];
  for (const spec of specs) {
    const startFrame = Math.max(0, Math.min(segment.durationInFrames - 1, wordFrameForAnchor(segment, spec.anchor)));
    const endFrame = Math.min(segment.durationInFrames, startFrame + spec.durationFrames);
    if (endFrame - startFrame < 10) continue;
    brolls.push({
      url: spec.url,
      startFrame,
      endFrame,
      sourceDurationSec: undefined,
      source: spec.source,
      mediaType: spec.mediaType,
      query: dapitalCleanBrollText(spec.query),
      title: dapitalCleanBrollText(spec.title),
      attributionSource: spec.source === "generated" ? "cached_ai_broll" : "dapital_storyboard",
    });
  }
  return normalizeSegmentBrolls(segment, brolls);
}

function aiStoryboardSpecsForSegment(segment: FrameSegment, scriptContext: string): AiStoryboardSpec[] {
  const text = segment.text.toLowerCase();
  if (dapitalNeedsDeterministicProofCard(segment.text)) {
    return [];
  }
  if (dapitalNeedsReadableEvidencePanel(segment.text)) {
    const hybridScene = /\b(?:bell|confetti|courtroom|security cam|cctv|poker|dealer|thanksgiving|gym|package|doorstep|headline|newspaper)\b/i
      .test(segment.text);
    return [{
      title: dapitalAiLabel(hybridScene ? "hybrid" : "evidence", hybridScene ? "script claim with readable proof overlay" : "readable market claim panel"),
      query: `ai-generated | readable evidence | ${segment.text.slice(0, 90)}`,
      anchor: /\b[a-z0-9]+\b/i,
      durationFrames: 108,
      prompt: dynamicDapitalPrompt({
        segment,
        scriptContext,
        slot: "proof_source",
        forceEvidence: true,
      }),
      dynamic: true,
    }];
  }
  if (/\bdead last|info chain|blows up\b/.test(text)) {
    return [];
  }
  if (/\bpeople tweet\b/.test(text)) {
    return [];
  }
  if (/\bkorean|chinese|vietnamese|telegrams|translated\b/.test(text)) {
      return [{
      title: dapitalAiLabel("concept", "realistic private chats cook first"),
      query: "ai-generated | realistic private chat signal desk",
      anchor: /\bkorean/i,
      durationFrames: 104,
      assetUrl: DAPITAL_STORYBOARD_ASSETS.aiRealPrivateSignalDesk,
      prompt:
        "Horizontal 16:9 cinematic B-roll image: several private groups of traders in different rooms connected by colored light beams, a valuable signal moving across rooms before reaching a separate late trader. Use only abstract lights and people. Do not show flags, language characters, chat bubbles, phones, screens, coins, crypto symbols, logos, charts, text, letters, numbers, UI, documents, or signs.",
    }];
  }
  if (/\btimeline\b/.test(text)) {
    return [];
  }
  if (/\bdon't speak korean|over for me\b/.test(text)) {
    return [{
      title: dapitalAiLabel("concept", "stuck behind the language wall"),
      query: "ai-generated | Stewie struggle speaking Korean",
      anchor: /\bkorean|over/i,
      durationFrames: 96,
      assetUrl: DAPITAL_STORYBOARD_ASSETS.aiStewieKoreanStruggle,
      prompt:
        "Horizontal 16:9 cinematic B-roll image: a frustrated trader blocked by a translucent wall of abstract glowing patterns, a valuable light signal visible on the other side. The wall must contain no symbols or writing. Do not show text, letters, numbers, language characters, phones, chat bubbles, coins, logos, charts, screens, UI, documents, or signs.",
    }];
  }
  if (/\blast to first|bumps me|bet\b/.test(text)) {
    return [];
  }
  if (/\bguaranteed|stops?|leverage|risk\b/.test(text)) {
    return [];
  }
  if (
    !/\bdapital does|pulls trading signals|ranked|language wall|feed|comment trade|hop on\b/.test(text) &&
    !/\balready 5x|5x'd|why am i this cooked\b/.test(text)
  ) {
    return [{
      title: dapitalAiLabel("concept", "script-specific Dapital claim visual"),
      query: `ai-generated | fresh realistic | ${segment.text.slice(0, 90)}`,
      anchor: /\b[a-z0-9]+\b/i,
      durationFrames: 96,
      prompt: dynamicDapitalPrompt({
        segment,
        scriptContext,
        slot: "concept_visual",
      }),
      dynamic: true,
    }];
  }
  return [];
}

async function resolveAiStoryboardBrollsForSegment(params: {
  segment: FrameSegment;
  usedBrollUrls: Set<string>;
  fps: number;
  seed: string;
  scriptContext: string;
  aiBudget: DynamicAiBudget;
}): Promise<FrameBroll[]> {
  const resolved: FrameBroll[] = [];
  for (const spec of aiStoryboardSpecsForSegment(params.segment, params.scriptContext)) {
    if (spec.dynamic && !hasDynamicAiBudget(params.aiBudget)) {
      break;
    }
    const startFrame = Math.max(0, Math.min(params.segment.durationInFrames - 1, wordFrameForAnchor(params.segment, spec.anchor)));
    const endFrame = Math.min(params.segment.durationInFrames, startFrame + spec.durationFrames);
    if (endFrame - startFrame < 10) continue;
    const dynamicResult = spec.dynamic
      ? await generateDynamicDapitalAiBrollGuarded(
          spec,
          params.seed,
          `segment ${params.segment.id} ${dapitalCleanBrollText(spec.title)}`,
        )
      : spec.assetUrl
        ? { url: spec.assetUrl, mediaType: "image" as const, sourceDurationSec: undefined }
        : null;
    if (!dynamicResult) continue;
    if (params.usedBrollUrls.has(dynamicResult.url)) continue;
    params.usedBrollUrls.add(dynamicResult.url);
    if (spec.dynamic) {
      noteDynamicAiBrollUsed(params.aiBudget);
    }
    resolved.push({
      url: dynamicResult.url,
      startFrame,
      endFrame,
      sourceDurationSec: dynamicResult.sourceDurationSec,
      source: "generated",
      mediaType: dynamicResult.mediaType,
      query: dapitalCleanBrollText(spec.query),
      title: dapitalCleanBrollText(spec.title),
      attributionSource: dapitalNeedsReadableEvidencePanel(params.segment.text) ? "openai_dapital_evidence" : "cached_ai_broll",
    });
  }
  return resolved;
}

function normalizeSegmentBrolls(segment: FrameSegment, brolls: FrameBroll[]): FrameBroll[] {
  const maxCount = maxBrollsForSegment(segment);
  const sorted = [...brolls].sort((left, right) => left.startFrame - right.startFrame);
  const normalized: FrameBroll[] = [];
  let cursor = 0;
  const minGapFrames = 8;

  for (const broll of sorted) {
    if (normalized.length >= maxCount) break;
    const originalDuration = Math.max(42, broll.endFrame - broll.startFrame);
    const startFrame = Math.max(broll.startFrame, cursor === 0 ? 0 : cursor + minGapFrames);
    const endFrame = Math.min(segment.durationInFrames, startFrame + originalDuration);
    if (endFrame - startFrame < 10) {
      continue;
    }
    normalized.push({
      ...broll,
      startFrame,
      endFrame,
    });
    cursor = endFrame;
  }

  // Long claim lines were leaving 3-4s uncovered tails where the gameplay
  // background became the de-facto "evidence" (the final gate read it as an
  // unrelated racing-game shot). Extend the last visual toward the segment
  // end, bounded by BRollLayer's per-media display caps so the planner
  // window and the renderer stay in agreement.
  const last = normalized[normalized.length - 1];
  if (last) {
    const tailFrames = segment.durationInFrames - last.endFrame;
    if (tailFrames > 36) {
      const layerCapFrames = Math.round(
        30 * (last.mediaType === "video" || last.mediaType === "gif" ? 5.6 : 5.8),
      );
      last.endFrame = Math.min(
        segment.durationInFrames,
        Math.max(last.endFrame, last.startFrame + layerCapFrames),
      );
    }
  }

  return normalized;
}

function sfxTypeForBroll(segment: FrameSegment, broll: FrameBroll): SfxEvent["type"] {
  const descriptor = `${segment.text} ${broll.title ?? ""} ${broll.query ?? ""}`.toLowerCase();
  if (/\bcta_card|comment trade|comment alpha\b/.test(descriptor)) return "cta_pop";
  if (/\bhook_graphic|5x|cooked\b/.test(descriptor)) return "hit";
  if (/\bexit liquidity|guaranteed|stops?|leverage|risk controls\b/.test(descriptor)) return "card_pop";
  if (/\bofficial|product|ui|dapital|app|holdings|feed|watchlist\b/.test(descriptor)) return "card_pop";
  if (/\bai generated|language|korean|timeline|lag|market already|readable evidence\b/.test(descriptor)) return "whoosh";
  return "card_pop";
}

function sfxVolumeForType(type: SfxEvent["type"]): number {
  if (type === "impact") return 0.24;
  if (type === "hit") return 0.33;
  if (type === "whoosh") return 0.2;
  if (type === "card_pop") return 0.18;
  if (type === "cta_pop") return 0.2;
  return 0.16;
}

function buildDapitalBrollSfxEvents(segments: FrameSegment[], fps: number): SfxEvent[] {
  const events: SfxEvent[] = [];
  let cursor = 0;
  let lastEventFrame = -Infinity;
  const minGapFrames = Math.round(fps * 0.42);
  for (const segment of segments) {
    const brolls = segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : [];
    for (const broll of brolls) {
      const type = sfxTypeForBroll(segment, broll);
      const frame = cursor + broll.startFrame;
      if (frame - lastEventFrame < minGapFrames) continue;
      events.push({
        frame,
        type,
        volume: sfxVolumeForType(type),
        assetPath: DAPITAL_BROLL_SFX_ASSETS[type],
        reason: `dapital_broll_in:${segment.lineNumber}:${broll.title ?? broll.query ?? "gallery"}`,
      });
      lastEventFrame = frame;
    }
    cursor += segment.durationInFrames;
  }
  return events;
}

function isOfficialDapitalProductBroll(broll: FrameBroll): boolean {
  const descriptor = `${broll.url} ${broll.title ?? ""} ${broll.query ?? ""}`.toLowerCase();
  return (
    /dapital-dapital_clip_9cd211d842be/.test(descriptor) ||
    /dapital_drive_app_/.test(descriptor) ||
    /official dapital app ad|clear dapital account ui|product payoff/.test(descriptor)
  );
}

function overlapsCaption(group: FrameCaptionGroup, broll: FrameBroll): boolean {
  return group.startFrame < broll.endFrame && group.endFrame > broll.startFrame;
}

function repairProductUiCaptions(segment: FrameSegment): FrameSegment {
  const brolls = segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : [];
  const productBrolls = brolls.filter(isOfficialDapitalProductBroll);
  if (productBrolls.length === 0) {
    return segment;
  }

  let changed = false;
  const captionGroups = segment.captionGroups.map((group) => {
    if (!productBrolls.some((broll) => overlapsCaption(group, broll))) {
      return group;
    }
    changed = true;
    return {
      ...group,
      layout: {
        ...group.layout,
        fontSize: Math.min(group.layout.fontSize, 76),
        yPercent: 68,
        xPercent: 50,
        maxWidth: Math.min(group.layout.maxWidth ?? 900, 880),
        textAlign: "center" as const,
        anchor: "center" as const,
      },
    };
  });

  return changed ? { ...segment, captionGroups } : segment;
}

function needsAiLanguageConcept(beat: BeatTimelineBeat): boolean {
  return /\bkorean|chinese|vietnamese|telegram|translated|english|language\b/i.test(beat.spokenText) &&
    !/\bdapital|feed|ranked|signals\b/i.test(beat.spokenText);
}

function needsScriptSpecificAiConcept(beat: BeatTimelineBeat): boolean {
  return needsAiLanguageConcept(beat) ||
    dapitalNeedsReadableEvidencePanel(beat.spokenText) ||
    /\btimeline|lag|hours|clean the sheets|don't speak korean|over for me\b/i.test(beat.spokenText);
}

/** A beat whose line paints a concrete PHYSICAL/non-product scene the
 * trading/watchlist library can't depict (courtroom, poker table, security
 * cam, dinner toast, gym bench, a rival broker app...). v3 hooks lean on
 * these metaphors heavily; the library returns a trading clip that
 * contradicts the narration and the gate flags broll_mismatch. Route these
 * to the AI generator, which draws the actual scene. Product lines (mention
 * Dapital / the leaderboard) are excluded — those want real Dapital UI. */
const PHYSICAL_SCENE_VOCAB =
  /\b(security cam(?:era)?|cctv|surveillance|footage|courtroom|courthouse|judge|jury|verdict|exhibit|witness|on trial|casino|poker|blackjack|dealer|roulette|slot machine|cut card|thanksgiving|dinner table|wine glass|toast(?:ed|ing)?|uncle|cousin|gym|barbell|bench(?: press)?|dumbbell|treadmill|spotter|delivery|package|doorstep|courier|warehouse|museum|plaque|trading card|auction|newspaper|headline print|front page|morning paper|horse race|photo finish|stopwatch|metronome|countdown(?: clock)?|opening bell|starting gun|kitchen|recipe|buffet|herd|cattle|stampede|dominoes|puppet|conveyor|assembly line|vending machine|lottery|robinhood|brokerage|broker app|coinbase|binance|telegram|discord|group chat|gainers?(?: tab)?|losers? tab|trending tab|search bar|no results)\b/i;

function describesPhysicalScene(beat: BeatTimelineBeat): boolean {
  if (!PHYSICAL_SCENE_VOCAB.test(beat.spokenText)) {
    return false;
  }
  // Only the brand/leaderboard mention gates this off — generic words like
  // "timestamp" legitimately appear inside scene lines (a security cam that
  // "timestamps" a guru is still a security-cam scene).
  return !/\bdapital\b|\bleaderboard\b/i.test(beat.spokenText);
}

function selectScriptSpecificAiBeatIds(beats: BeatTimelineBeat[]): Set<string> {
  const sorted = [...beats]
    .filter((beat) => beat.evidenceCard.type !== "none")
    .sort((left, right) => left.startSec - right.startSec);
  const selected = new Set<string>();
  const add = (predicate: (beat: BeatTimelineBeat) => boolean) => {
    if (selected.size >= 4) return;
    const beat = sorted.find((item) =>
      !selected.has(item.id) &&
      !/\bdapital|feed|ranked|signals|stops?|leverage|exit liquidity\b/i.test(item.spokenText) &&
      predicate(item)
    );
    if (beat) selected.add(beat.id);
  };

  add((beat) => /\bkorean|chinese|vietnamese|telegram|translated|english\b/i.test(beat.spokenText));
  add((beat) => /\bdon't speak korean|over for me\b/i.test(beat.spokenText));
  add((beat) => /\btimeline|lag|hours|clean the sheets\b/i.test(beat.spokenText));
  add((beat) => /\bdead last|info chain|blows up|people tweet|cooked\b/i.test(beat.spokenText));
  add((beat) => /\bmarket|move|already had its fun|showing up\b/i.test(beat.spokenText));
  add((beat) => dapitalNeedsReadableEvidencePanel(beat.spokenText));

  return selected;
}

function cachedAiConceptForBeat(beat: BeatTimelineBeat): { url: string; title: string; query: string } | null {
  return null;
}

function cachedAiBrollForBeat(beat: BeatTimelineBeat, existing: FrameBroll): FrameBroll | null {
  const concept = cachedAiConceptForBeat(beat);
  if (!concept) return null;
  return {
    ...existing,
    url: concept.url,
    source: "generated",
    mediaType: "image",
    sourceDurationSec: undefined,
    query: concept.query,
    title: concept.title,
    attributionUrl: undefined,
    attributionSource: "cached_ai_broll",
  };
}

async function resolveAiLanguageConceptBroll(params: {
  segment: FrameSegment;
  beat: BeatTimelineBeat;
  existing: FrameBroll;
  usedBrollUrls: Set<string>;
  fps: number;
}): Promise<FrameBroll | null> {
  const company = getCompanyConfig("dapital");
  if (!company) return null;
  const planned = plannedSegmentForBeat(params.segment, params.beat, "concept_visual");
  const plan = planned.brollPlan;
  const generated = await resolveBrollsForSegment({
    company,
    segment: {
      ...planned,
      brollPlan: plan
        ? {
            ...plan,
            sopSlotType: "concept_visual",
            visualType: "generated",
            searchQuery: "",
            reactionQuery: "",
            generationPrompt:
              "Horizontal 16:9 cinematic concept image: multilingual crypto trading signals spreading through Korean, Chinese, and Vietnamese private chat communities before reaching English-language traders. Picture-only, no words, no letters, no numbers, no chat bubbles, no app UI, no logos, no readable screens.",
            visualReason:
              "The language-group-chat claim has no precise Dapital gallery proof clip, so use a no-text AI concept visual instead of unrelated market footage.",
          }
        : null,
    },
    words: params.segment.words.map((word) => ({
      text: word.text,
      start: word.startFrame / params.fps,
      end: word.endFrame / params.fps,
      highlighted: word.highlighted,
      highlightColor: word.highlightColor,
    })),
    durationSec: params.segment.durationInFrames / params.fps,
    usedBrollUrls: params.usedBrollUrls,
  });
  const first = generated.find((broll) => broll.source === "generated") ?? generated[0];
  if (!first) return null;
  params.usedBrollUrls.add(first.url);
  return {
    ...params.existing,
    url: first.url,
    source: first.source,
    mediaType: first.mediaType,
    sourceDurationSec: first.sourceDurationSec,
    query: first.query,
    title: first.title ?? "AI language-arbitrage concept",
    attributionUrl: first.attributionUrl,
    attributionSource: first.attributionSource,
  };
}

async function resolveDapitalAiFallbackForBeat(params: {
  segment: FrameSegment;
  beat: BeatTimelineBeat;
  existing: FrameBroll;
  slot: DapitalLibrarySlot;
  usedBrollUrls: Set<string>;
  seed: string;
  scriptContext: string;
  aiBudget: DynamicAiBudget;
}): Promise<FrameBroll | null> {
  if (dapitalNeedsDeterministicProofCard(params.beat.spokenText)) {
    const cardBroll = deterministicProofCardForSegment(
      params.segment,
      params.beat.spokenText,
      params.existing.startFrame,
    );
    const cardUrl = cardBroll.url;
    if (params.usedBrollUrls.has(cardUrl)) {
      return null;
    }
    params.usedBrollUrls.add(cardUrl);
    return {
      ...params.existing,
      ...cardBroll,
      attributionUrl: undefined,
    };
  }
  if (isTestRuntime()) {
    return null;
  }
  if (!hasDynamicAiBudget(params.aiBudget)) {
    return null;
  }
  const spec: AiStoryboardSpec = {
    title: dapitalNeedsReadableEvidencePanel(params.beat.spokenText)
      ? dapitalAiLabel("evidence", "script-specific Dapital proof visual")
      : "AI fallback: script-specific Dapital B-roll",
    query: `dapital-approved-library | ai-fallback | ${params.beat.spokenText.slice(0, 90)}`,
    anchor: /\b[a-z0-9]+\b/i,
    durationFrames: displayFramesForSlot(
      dapitalNeedsReadableEvidencePanel(params.beat.spokenText) ? "proof_source" : "concept_visual",
      params.segment.durationInFrames,
      Math.max(0, params.existing.startFrame),
    ),
    prompt: dynamicDapitalPrompt({
      segment: params.segment,
      scriptContext: params.scriptContext,
      slot: params.slot,
      forceEvidence: dapitalNeedsReadableEvidencePanel(params.beat.spokenText),
    }),
    dynamic: true,
  };
  const dynamicResult = await generateDynamicDapitalAiBrollGuarded(
    spec,
    params.seed,
    `beat ${params.beat.id} ${spec.title}`,
  );
  if (!dynamicResult || params.usedBrollUrls.has(dynamicResult.url)) {
    return null;
  }
  params.usedBrollUrls.add(dynamicResult.url);
  noteDynamicAiBrollUsed(params.aiBudget);
  const startFrame = Math.max(0, params.existing.startFrame);
  const endFrame = Math.min(
    params.segment.durationInFrames,
    startFrame + displayFramesForSlot("concept_visual", params.segment.durationInFrames, startFrame),
  );
  return {
    ...params.existing,
    startFrame,
    endFrame,
    url: dynamicResult.url,
    source: "generated",
    mediaType: dynamicResult.mediaType,
    sourceDurationSec: dynamicResult.sourceDurationSec,
    query: spec.query,
    title: dapitalCleanBrollText(spec.title),
    attributionUrl: undefined,
    attributionSource: dapitalNeedsReadableEvidencePanel(params.beat.spokenText)
      ? "openai_dapital_evidence"
      : "openai_script_context_fallback",
  };
}

async function resolveDapitalCtaBrollForSegment(params: {
  segment: FrameSegment;
  usedBrollUrls: Set<string>;
  seed: string;
}): Promise<FrameBroll | null> {
  const clipId = ctaClipIdForSeed(params.seed);
  const planned: PlannedSegment = {
    id: `${params.segment.id}-cta`,
    lineNumber: params.segment.lineNumber,
    rawLine: `${params.segment.speaker}: ${params.segment.text}`,
    text: params.segment.text,
    scriptMode: params.segment.scriptMode,
    speaker: params.segment.speaker,
    speakerSource: "inferred",
    manualBroll: null,
    highlightPhrases: ["Dapital"],
    highlightSource: "inferred",
    brollPlan: {
      decisionSource: "director",
      sopSlotType: "cta_card",
      visualType: "playbook_visual",
      searchQuery: `dapital_clip_id:${clipId} official Dapital CTA brand close`,
      reactionQuery: "",
      generationPrompt: "",
      anchorPhrase: "Dapital",
      confidence: 1,
      visualReason: "Use approved Dapital brand-close CTA asset.",
      reuseReason: "none",
    },
  };
  const resolved = await resolveDapitalLibraryBroll({
    slot: "cta_card",
    segment: planned,
    usedBrollUrls: params.usedBrollUrls,
  });
  if (!resolved) return null;
  params.usedBrollUrls.add(resolved.url);
  const startFrame = Math.max(0, wordFrameForAnchor(params.segment, /\bcomment|trade|hop|best|dapital/i));
  return {
    url: resolved.url,
    startFrame,
    endFrame: Math.min(params.segment.durationInFrames, startFrame + displayFramesForSlot("cta_card", params.segment.durationInFrames, startFrame)),
    sourceDurationSec: resolved.sourceDurationSec,
    source: resolved.source,
    mediaType: resolved.mediaType,
    query: resolved.query,
    title: resolved.title,
    attributionUrl: resolved.attributionUrl,
    attributionSource: resolved.attributionSource,
  };
}

function plannedSegmentForBeat(segment: FrameSegment, beat: BeatTimelineBeat, slot: DapitalLibrarySlot): PlannedSegment {
  return {
    id: `${segment.id}-${beat.id}`,
    lineNumber: segment.lineNumber,
    rawLine: `${segment.speaker}: ${beat.spokenText}`,
    text: beat.spokenText,
    scriptMode: segment.scriptMode,
    speaker: beat.speaker,
    speakerSource: "inferred",
    manualBroll: null,
    highlightPhrases: beat.emphasisWords,
    highlightSource: beat.emphasisWords.length > 0 ? "inferred" : "none",
    brollPlan: {
      decisionSource: "director",
      sopSlotType: slot,
      visualType: visualTypeForSlot(slot),
      searchQuery: [
        beat.spokenText,
        beat.captionKeywords.join(" "),
        beat.evidenceCard.title,
        "dapital approved library",
      ].filter(Boolean).join(" "),
      reactionQuery: slot === "reaction_meme" ? beat.spokenText : "",
      generationPrompt: "",
      anchorPhrase: beat.captionKeywords.join(" ") || null,
      confidence: 1,
      visualReason: `Beat timeline ${beat.function} uses Dapital approved gallery slot ${slot}.`,
      reuseReason: "none",
    },
  };
}

function beatsByLine(inputProps: MainCompositionInputProps): Map<number, BeatTimelineBeat[]> {
  const map = new Map<number, BeatTimelineBeat[]>();
  for (const beat of inputProps.beatTimeline?.beats ?? []) {
    if (beat.evidenceCard.type === "none") continue;
    const beats = map.get(beat.lineNumber) ?? [];
    beats.push(beat);
    map.set(beat.lineNumber, beats);
  }
  for (const beats of map.values()) {
    beats.sort((left, right) => left.startSec - right.startSec);
  }
  return map;
}

export async function applyDapitalGalleryBrollToFrameProps(
  inputProps: MainCompositionInputProps,
): Promise<MainCompositionInputProps> {
  if (inputProps.companyId !== "dapital" || !inputProps.beatTimeline) {
    return inputProps;
  }

  const beatMap = beatsByLine(inputProps);
  const selectedBeatIds = selectKeyBrollBeats(inputProps.beatTimeline.beats);
  const scriptSpecificAiBeatIds = selectScriptSpecificAiBeatIds(inputProps.beatTimeline.beats);
  const aiBudget: DynamicAiBudget = {
    used: 0,
    max: maxDynamicAiBrollsPerRender(selectedBeatIds.size + inputProps.segments.length),
  };
  const usedBrollUrls = new Set<string>();
  const variantSeed = variantSeedFromInputProps(inputProps);
  const segments: FrameSegment[] = [];
  const revealLine = firstDapitalRevealLine(inputProps.segments);
  let hasUsedDapitalRevealAd = false;
  for (const segment of inputProps.segments) {
    const isPreReveal = revealLine >= 0 && segment.lineNumber < revealLine;
    const scriptContext = scriptContextForSegment(inputProps, segment);
    const beats = beatMap.get(segment.lineNumber);
    const existingBrolls = segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : [];
    const resolvedBrolls: FrameBroll[] = [];

    if (isDapitalCtaSegment(segment)) {
      const ctaBroll = await resolveDapitalCtaBrollForSegment({
        segment,
        usedBrollUrls,
        seed: `${variantSeed}:${segment.id}:cta`,
      });
      const normalizedBrolls = normalizeSegmentBrolls(segment, ctaBroll ? [ctaBroll] : []);
      segments.push(repairProductUiCaptions({
        ...segment,
        broll: normalizedBrolls[0] ?? null,
        brolls: normalizedBrolls,
      }));
      continue;
    }

    // The first Dapital mention always plays the official ad intro — the
    // brand's first appearance must be the polished promo, never a raw UI
    // screen recording (operator rule).
    if (!hasUsedDapitalRevealAd && revealLine >= 0 && segment.lineNumber === revealLine && !isDapitalCtaSegment(segment)) {
      const startFrame = Math.max(0, wordFrameForAnchor(segment, /\bdapital|pulls/i));
      const revealBroll: FrameBroll = {
        url: DAPITAL_STORYBOARD_ASSETS.officialAdIntro,
        startFrame,
        endFrame: Math.min(segment.durationInFrames, startFrame + displayFramesForSlot("product_bridge", segment.durationInFrames, startFrame)),
        sourceDurationSec: undefined,
        source: "manual",
        mediaType: "video",
        query: "official Dapital ad | first product reveal",
        title: "first Dapital reveal official ad",
        attributionSource: "dapital_storyboard",
      };
      usedBrollUrls.add(revealBroll.url);
      hasUsedDapitalRevealAd = true;
      const revealBrolls = [revealBroll];
      if (dapitalNeedsDeterministicProofCard(segment.text)) {
        const proofStartFrame = Math.min(
          segment.durationInFrames - 1,
          startFrame + Math.round((inputProps.fps ?? 30) * 2.15),
        );
        const proofCard = deterministicProofCardForSegment(segment, segment.text, proofStartFrame);
        if (!usedBrollUrls.has(proofCard.url)) {
          usedBrollUrls.add(proofCard.url);
          revealBrolls.push(proofCard);
        }
      }
      const normalizedBrolls = normalizeSegmentBrolls(segment, revealBrolls);
      segments.push(repairProductUiCaptions({
        ...segment,
        broll: normalizedBrolls[0] ?? null,
        brolls: normalizedBrolls,
      }));
      continue;
    }

    // Plain hooks come from the user-provided hook library (hook_graphic
    // manifests). Specific market-claim hooks need readable evidence/hybrid
    // panels, otherwise the gate sees a generic chart against exact narration.
    const isHookSegment = (beats ?? []).some((beat) => beat.function === "hook");
    const hookNeedsEvidence = isHookSegment && dapitalNeedsReadableEvidencePanel(segment.text);
    if ((!isHookSegment || hookNeedsEvidence) && !beats?.length) {
      for (const broll of storyboardBrollsForSegment(segment)) {
        if (usedBrollUrls.has(broll.url)) continue;
        if (broll.source === "generated") {
          if (!hasDynamicAiBudget(aiBudget)) continue;
          noteDynamicAiBrollUsed(aiBudget);
        }
        usedBrollUrls.add(broll.url);
        resolvedBrolls.push(broll);
      }

      if (dapitalNeedsDeterministicProofCard(segment.text)) {
        const cardBroll = deterministicProofCardForSegment(segment, segment.text);
        if (!usedBrollUrls.has(cardBroll.url)) {
          usedBrollUrls.add(cardBroll.url);
          resolvedBrolls.push(cardBroll);
        }
      } else {
        for (const broll of await resolveAiStoryboardBrollsForSegment({
          segment,
          usedBrollUrls,
          fps: inputProps.fps,
          seed: `${variantSeed}:${segment.id}:ai-generated`,
          scriptContext,
          aiBudget,
        })) {
          resolvedBrolls.push(broll);
        }
      }
    }

    if (!beats?.length) {
      const normalizedBrolls = normalizeSegmentBrolls(segment, isPreReveal ? filterPreRevealBrolls(resolvedBrolls) : resolvedBrolls);
      segments.push(repairProductUiCaptions({
        ...segment,
        broll: normalizedBrolls[0] ?? null,
        brolls: normalizedBrolls,
      }));
      continue;
    }

    const selectedBeats = beats.filter((beat) => selectedBeatIds.has(beat.id));
    for (let index = 0; index < selectedBeats.length; index++) {
      const beat = selectedBeats[index];
      if (!selectedBeatIds.has(beat.id)) {
        continue;
      }
      const beatSlot = slotForBeat(beat);
      const slot: DapitalLibrarySlot =
        isPreReveal && (beatSlot === "product_bridge" || beatSlot === "cta_card")
          ? "concept_visual"
          : beatSlot;
      const existing = existingBrolls[index] ?? placeholderBrollForBeat(segment, beats, beat, slot);
      if (
        dapitalNeedsDeterministicProofCard(beat.spokenText) &&
        slot !== "cta_card"
      ) {
        const cardBroll = deterministicProofCardForSegment(segment, beat.spokenText, existing.startFrame);
        if (!usedBrollUrls.has(cardBroll.url)) {
          usedBrollUrls.add(cardBroll.url);
          resolvedBrolls.push({
            ...existing,
            ...cardBroll,
          });
        }
        continue;
      }
      // Library-first: even physical/script-specific beats should try the
      // curated Dapital library first. AI only fills real gaps after the
      // approved library cannot find a sufficiently relevant clip.
      const sceneNeedsAi =
        describesPhysicalScene(beat) && slot !== "product_bridge" && slot !== "cta_card";
      const specificClaim =
        /\brank(?:s|ed|ing)?|receipts?|timestamps?|watchlist|hyperliquid|perps?|post[- ]and[- ]earn|pnl|verified|kioxia|hynix|micron|sandisk|leverage|history\b/i
          .test(beat.spokenText) ||
        dapitalNeedsReadableEvidencePanel(beat.spokenText);
      const resolved = await resolveDapitalLibraryBroll({
        slot,
        segment: plannedSegmentForBeat(segment, beat, slot),
        usedBrollUrls,
        varietySeed: variantSeed,
        minClaimKeywordOverlap:
          specificClaim && (slot === "product_bridge" || slot === "proof_source" || slot === "concept_visual")
            ? 2
            : undefined,
      });
      if (resolved) {
        usedBrollUrls.add(resolved.url);
        const startFrame = Math.max(0, existing.startFrame);
        const endFrame = Math.min(
          segment.durationInFrames,
          startFrame + displayFramesForSlot(slot, segment.durationInFrames, startFrame),
        );
        resolvedBrolls.push({
          ...existing,
          startFrame,
          endFrame,
          url: resolved.url,
          source: resolved.source,
          mediaType: resolved.mediaType,
          sourceDurationSec: resolved.sourceDurationSec,
          query: resolved.query,
          title: resolved.title,
          attributionUrl: resolved.attributionUrl,
          attributionSource: resolved.attributionSource,
        });
        continue;
      }

      // Library came up empty for this beat. Use AI only as a bounded gap-fill
      // for genuinely specific scenes/claims; otherwise leave the slot empty
      // instead of turning the whole render into AI B-roll.
      if (
        scriptSpecificAiBeatIds.has(beat.id) ||
        needsScriptSpecificAiConcept(beat) ||
        sceneNeedsAi ||
        specificClaim
      ) {
        const aiFallback = await resolveDapitalAiFallbackForBeat({
          segment,
          beat,
          existing,
          slot,
          usedBrollUrls,
          seed: `${variantSeed}:${segment.id}:${beat.id}`,
          scriptContext,
          aiBudget,
        });
        if (aiFallback) {
          resolvedBrolls.push(aiFallback);
        }
      }
    }

    const normalizedBrolls = normalizeSegmentBrolls(segment, isPreReveal ? filterPreRevealBrolls(resolvedBrolls) : resolvedBrolls);
    segments.push(repairProductUiCaptions({
      ...segment,
      broll: normalizedBrolls[0] ?? null,
      brolls: normalizedBrolls,
    }));
  }

  return {
    ...inputProps,
    musicBed: {
      enabled: true,
      assetPath: inputProps.musicBed?.assetPath ?? "assets/music/selected-tracks/03-BOUNTYHUNTER-WOOPS-TECHNO-[yIZw-Tg5cFg].mp3",
      volume: 0.145,
      ducking: {
        enabled: true,
        voiceActiveVolume: 0.118,
        noVoiceVolume: 0.17,
      },
    },
    segments,
    sfxEvents: capSfxEventDensity(
      buildDapitalBrollSfxEvents(segments, inputProps.fps ?? 30),
      inputProps.fps ?? 30,
    ),
  };
}
