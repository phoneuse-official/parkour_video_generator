import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { companyIdErrorMessage } from "@/config/brand";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { BACKGROUND_VIDEOS } from "@/config/backgroundVideos";
import { selectRandomBackgroundVideo, selectStandardBackgroundVideo } from "@/lib/backgroundSelection";
import { isOpeningDiversificationEnabled } from "@/lib/openingDiversification";
import { parseScript, ScriptParseError, normalizeForMatch } from "@/lib/parseScript";
import { synthesizeSpeechDetailed } from "@/lib/elevenlabs";
import { padMp3TrailingSilence } from "@/lib/_node/audioPadding";
import { transcribeWords } from "@/lib/whisper";
import { getCharacter } from "@/config/characters";
import { resolveInterSegmentPauseSec, resolveTailPaddingSec, resolveSegmentDurationSec, type SegmentPacing } from "@/lib/audioTiming";
import { writeSpeechAudioWithVoiceVariation } from "@/lib/audioVoiceVariation";
import { captionCoverageReport, toFrameSegments } from "@/lib/toFrameSegments";
import { alignCaptionWordsToTimings, detectTtsCaptionWarnings, prepareTtsText } from "@/lib/ttsText";
import { textLooksLikeCallToAction } from "@/lib/ctaAudio";
import { planSegments } from "@/lib/planner";
import {
  applyBrollDirector,
  enforceBrollQualityRepairs,
} from "@/lib/brollDirector";
import { buildSopComplianceReport, inferScriptMode } from "@/lib/sopCompliance";
import { buildBrollAssetQaReport } from "@/lib/brollAssetQa";
import { normalizeSourceMedia } from "@/lib/sourceMedia";
import { applyExclusiveBeatPipeline } from "@/lib/beatRenderProps";
import {
  createExclusiveVisualContractAuthority,
  isExclusiveVisualContract,
  type ExclusiveVisualContract,
  type ExclusiveVisualContractAuthority,
} from "@/lib/exclusiveVisualContract";
import {
  ExclusiveRenderPreflightError,
  rebuildExclusiveRenderQualityContract,
} from "@/lib/exclusiveRenderQuality";
import { resolveBrollsForSegment } from "@/lib/broll";
import { generatedSegmentAudioFileName } from "@/lib/generatedAudio";
import {
  attachBackgroundToStyle,
  createCreativeProfile,
} from "@/lib/creativeDiversity";
import { readRecentCreativeUsage, recordCreativeUsage } from "@/lib/creativeUsageStore";
import {
  GENERATED_AUDIO_DIR,
  GENERATED_BACKGROUNDS_DIR,
  ensureGeneratedDirs,
  generatedAssetUrl,
  getGeneratedPropsPath,
  getGeneratedQualityContractPath,
  writeGeneratedJsonAtomically,
} from "@/lib/generatedPaths";
import {
  generatedBackgroundFileName,
  isRemoteBackgroundPath,
  pickCachedBackgroundFallback,
} from "@/lib/backgroundCacheFallback";
import { updateHistorySelection } from "@/lib/history";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";
import { getCompanyScopedVariantId, isSafeVariantId } from "@/lib/variant";
import { acquireExclusiveGenerationLock } from "@/lib/exclusiveGenerationLock";
import { preflightStudioMedia } from "@/lib/studioMediaPreflight";
import {
  isScriptMode,
  type GenerateResponse,
  type InputSegment,
  type MainCompositionInputProps,
  type PlannedSegment,
  type RenderedBroll,
  type RenderedSegment,
  type SelectedBackgroundClip,
} from "@/lib/types";

type GenerateQualityReport = NonNullable<GenerateResponse["qualityReport"]>;

export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

function cardKindFromUrl(url: string): string | null {
  if (!url.startsWith("card://")) {
    return null;
  }
  try {
    const raw = url.slice("card://".length);
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="), "base64").toString("utf8");
    const parsed = JSON.parse(json) as { kind?: unknown; title?: unknown; lines?: unknown };
    if (typeof parsed.kind === "string") {
      return parsed.kind;
    }
  } catch {
  }
  return null;
}

function isGenericCardUrl(url: string): boolean {
  if (!url.startsWith("card://")) {
    return false;
  }
  try {
    const raw = url.slice("card://".length);
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="), "base64").toString("utf8");
    const parsed = JSON.parse(json) as { title?: unknown; lines?: unknown };
    const title = typeof parsed.title === "string" ? parsed.title : "";
    const lines = Array.isArray(parsed.lines) ? parsed.lines.filter((line): line is string => typeof line === "string") : [];
    const genericLineRe = /^(picture|it|this|that|there|here|peter|stewie|comment|wait|bro|source proof|202[0-9])$/i;
    return lines.length === 0 || title === "SOURCE PROOF" || lines.some((line) => genericLineRe.test(line.trim()));
  } catch {
    return true;
  }
}

function segmentBrolls(segment: RenderedSegment): RenderedBroll[] {
  if (segment.brolls && segment.brolls.length > 0) {
    return segment.brolls;
  }
  return segment.broll ? [segment.broll] : [];
}

function textMentionsCompany(text: string, company: { name: string; mentionAliases: string[]; id: string }): boolean {
  const aliases = [company.name, ...company.mentionAliases, company.id]
    .filter(Boolean)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`\\b(?:${aliases.join("|")})\\b`, "i").test(text);
}

function textLooksLikeCta(text: string): boolean {
  return textLooksLikeCallToAction(text);
}

function isFastLibraryBrollMode(value: unknown): value is "fast_library" {
  return value === "fast_library";
}

function cleanFastCardLine(value: string): string | null {
  const cleaned = value
    .replace(/^(Peter|Stewie):\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/g, "");
  if (!cleaned || cleaned.length < 8) {
    return null;
  }
  return cleaned.length > 58 ? `${cleaned.slice(0, 55).trim()}...` : cleaned;
}

function fastCardLines(text: string, query: string): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map(cleanFastCardLine)
    .filter((line): line is string => Boolean(line));
  const queryLine = cleanFastCardLine(query);
  return Array.from(new Set([queryLine, ...sentences].filter((line): line is string => Boolean(line)))).slice(0, 3);
}

function encodeGenerateCardBroll(payload: {
  kind: string;
  eyebrow: string;
  title: string;
  lines: string[];
}): string {
  return `card://${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

function buildFastLibraryPlan(
  parsed: InputSegment[],
  company: NonNullable<ReturnType<typeof resolveCompanyConfig>>,
  scriptMode: NonNullable<PlannedSegment["scriptMode"]>,
): PlannedSegment[] {
  return parsed.map((segment, index) => {
    const text = segment.text;
    const lower = text.toLowerCase();
    const isData =
      /\b(\$|%|salary|compensation|pay|hiring|layoff|jobs?|headcount|offer|rejection|interview rate|conversion)\b/i.test(text);
    const isProof =
      /\b(source|report|study|news|article|linkedin|github|leetcode|openai|anthropic|google|meta|nvidia|amazon)\b/i.test(text);
    const visualType: NonNullable<PlannedSegment["brollPlan"]>["visualType"] =
      isData ? "data_card" : isProof ? "source_receipt" : "playbook_card";
    const title =
      visualType === "data_card" ? "FIELD SIGNAL" :
      visualType === "source_receipt" ? "SOURCE ANGLE" :
      "PRACTICAL MOVE";
    const speaker = segment.manualSpeaker ?? (index % 2 === 0 ? "stewie" : "peter");
    return {
      id: segment.id,
      lineNumber: segment.lineNumber,
      rawLine: segment.rawLine,
      text,
      scriptMode,
      speaker,
      speakerSource: segment.manualSpeaker ? "manual" : "inferred",
      manualBroll: segment.manualBroll,
      highlightPhrases: segment.manualHighlightPhrases,
      highlightSource: segment.manualHighlightPhrases.length > 0 ? "manual" : "none",
      brollPlan: {
        decisionSource: "inferred",
        sopSlotType: visualType === "source_receipt" ? "proof_source" : "concept_visual",
        visualType,
        searchQuery: `${company.name} ${title.toLowerCase()} ${lower.slice(0, 90)}`.trim(),
        reactionQuery: "",
        generationPrompt: "",
        anchorPhrase: null,
        confidence: 0.82,
        visualReason: "Fast library Growth mode: deterministic text-card B-roll for validation without external image search.",
        targetStartSec: 0,
        targetDurationSec: segment.lineNumber === 1 ? 3.2 : 2.6,
      },
    };
  });
}

function resolveFastLibraryBroll(
  segment: PlannedSegment,
  company: NonNullable<ReturnType<typeof resolveCompanyConfig>>,
  durationSec: number,
): RenderedBroll | null {
  const plan = segment.brollPlan;
  if (!plan || plan.visualType === "none") {
    return null;
  }
  const kind =
    plan.visualType === "data_card" || plan.visualType === "chart"
      ? "data_card"
      : plan.visualType === "source_receipt" || plan.visualType === "proof_card"
        ? "source_receipt"
        : "playbook_card";
  const title =
    kind === "data_card" ? "FIELD SIGNAL" :
    kind === "source_receipt" ? "SOURCE ANGLE" :
    "PRACTICAL MOVE";
  const lines = fastCardLines(segment.text, plan.searchQuery);
  if (lines.length === 0) {
    return null;
  }
  const end = Math.min(durationSec, Math.max(1.4, plan.targetDurationSec ?? 2.6));
  return {
    url: encodeGenerateCardBroll({
      kind,
      eyebrow: (company.followHandle || company.name).toUpperCase(),
      title,
      lines,
    }),
    start: 0,
    end,
    source: "generated",
    mediaType: "image",
    title,
    query: plan.searchQuery,
    anchorPhrase: plan.anchorPhrase,
  };
}

const DAPITAL_DEFAULT_CTA_LINE = "Comment TRADE and I'll send you the best way to hop on.";

function stripRedundantDapitalPostCta(parsed: InputSegment[]): InputSegment[] {
  const firstTailCtaIndex = parsed.findIndex((segment, index) =>
    index >= Math.max(0, parsed.length - 4) && textLooksLikeCta(segment.text)
  );
  if (firstTailCtaIndex === -1 || firstTailCtaIndex >= parsed.length - 1) {
    return parsed;
  }
  return parsed.map((segment, index) => {
    if (index <= firstTailCtaIndex) {
      return segment;
    }
    const stripped = segment.text
      .replace(/^\s*(?:do it|bet|exactly|yeah|yep|alright|fine)[.!?]?\s+/i, "")
      .trim();
    if (stripped === segment.text || stripped.length < 8) {
      return segment;
    }
    const speaker = segment.manualSpeaker ?? segment.rawLine.match(/^([A-Za-z0-9_-]+)\s*:/)?.[1] ?? "Peter";
    return {
      ...segment,
      text: stripped,
      rawLine: `${speaker}: ${stripped}`,
    };
  });
}

function ensureDapitalFinalCta(
  parsed: InputSegment[],
  companyId: string,
  scriptMode?: NonNullable<PlannedSegment["scriptMode"]>,
): InputSegment[] {
  if (companyId !== "dapital" || scriptMode === "technical_explainer" || parsed.length === 0) {
    return parsed;
  }
  const deduped = stripRedundantDapitalPostCta(parsed);
  const hasFinalCta = deduped
    .slice(Math.max(0, deduped.length - 4))
    .some((segment) => textLooksLikeCta(segment.text));
  if (hasFinalCta) {
    return deduped;
  }
  const lineNumber = Math.max(...deduped.map((segment) => segment.lineNumber), 0) + 1;
  return [
    ...deduped,
    {
      id: `seg-${String(parsed.length).padStart(3, "0")}`,
      lineNumber,
      rawLine: `Stewie: ${DAPITAL_DEFAULT_CTA_LINE}`,
      text: DAPITAL_DEFAULT_CTA_LINE,
      scriptMode: "soft_ad_short",
      manualSpeaker: "stewie",
      manualBroll: null,
      manualHighlightPhrases: ["Comment TRADE"],
    },
  ];
}

function allowsIntentionalBrollReuse(segment: PlannedSegment | undefined, company: { name: string; mentionAliases: string[]; id: string }): boolean {
  if (!segment) {
    return false;
  }
  const plans = segment.brollPlans?.length ? segment.brollPlans : segment.brollPlan ? [segment.brollPlan] : [];
  return plans.some((plan) => plan.sopSlotType === "product_bridge" || plan.sopSlotType === "cta_card") ||
    textMentionsCompany(segment.text, company) ||
    textLooksLikeCta(segment.text);
}

function brollDistributionReport(segments: RenderedSegment[]): {
  totalDurationSec: number;
  beatStartsSec: number[];
  firstBeatSec?: number;
  lastBeatSec?: number;
  maxGapSeconds: number;
  frontLoaded: boolean;
} {
  let elapsedSec = 0;
  const windows: Array<{ start: number; end: number }> = [];
  for (const segment of segments) {
    for (const broll of segmentBrolls(segment)) {
      windows.push({
        start: elapsedSec + broll.start,
        end: elapsedSec + broll.end,
      });
    }
    elapsedSec += segment.durationSec;
  }

  const sorted = windows.sort((left, right) => left.start - right.start);
  let cursor = 0;
  let maxGapSeconds = elapsedSec;
  if (sorted.length > 0) {
    maxGapSeconds = Math.max(0, sorted[0].start);
    for (const window of sorted) {
      maxGapSeconds = Math.max(maxGapSeconds, Math.max(0, window.start - cursor));
      cursor = Math.max(cursor, window.end);
    }
    maxGapSeconds = Math.max(maxGapSeconds, Math.max(0, elapsedSec - cursor));
  }

  const firstThirdLimit = elapsedSec / 3;
  const firstThirdCount = sorted.filter((window) => window.start <= firstThirdLimit).length;
  return {
    totalDurationSec: Math.round(elapsedSec * 10) / 10,
    beatStartsSec: sorted.map((window) => Math.round(window.start * 10) / 10),
    firstBeatSec: sorted[0] ? Math.round(sorted[0].start * 10) / 10 : undefined,
    lastBeatSec: sorted[sorted.length - 1]
      ? Math.round(sorted[sorted.length - 1].start * 10) / 10
      : undefined,
    maxGapSeconds: Math.round(maxGapSeconds * 10) / 10,
    frontLoaded: sorted.length >= 4 && firstThirdCount / sorted.length > 0.6,
  };
}

function brollStyleWarnings(params: {
  distribution: ReturnType<typeof brollDistributionReport>;
  resolvedCount: number;
  cardCount: number;
  generatedCount: number;
  meaningfulVisualBeats: number;
}): string[] {
  const warnings: string[] = [];
  if (params.distribution.maxGapSeconds > 9) {
    warnings.push(`max visual gap ${params.distribution.maxGapSeconds}s`);
  }
  if (params.distribution.frontLoaded) {
    warnings.push("visual beats are front-loaded");
  }
  if (params.cardCount > Math.max(2, Math.floor(params.resolvedCount * 0.35))) {
    warnings.push("too many fallback cards");
  }
  if (params.meaningfulVisualBeats < 3) {
    warnings.push("not enough meaningful B-roll");
  }
  return warnings.slice(0, 4);
}

function normalizeSegmentBrollWindows(
  brolls: RenderedBroll[],
  durationSec: number,
): RenderedBroll[] {
  const normalized: RenderedBroll[] = [];
  let cursor = 0;

  for (const broll of [...brolls].sort((left, right) => left.start - right.start)) {
    const start = Math.max(0, Math.min(durationSec, Math.max(broll.start, cursor)));
    const end = Math.max(start, Math.min(durationSec, broll.end));
    if (end - start < 0.75) {
      continue;
    }
    normalized.push({
      ...broll,
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
    });
    cursor = end;
  }

  return normalized;
}

function extendBrollCoverage(segments: RenderedSegment[], options: { denseDapital?: boolean } = {}): RenderedSegment[] {
  return segments.map((segment) => {
    const brolls = segmentBrolls(segment);
    if (brolls.length > 0) {
      const coveredBrolls = normalizeSegmentBrollWindows(brolls.map((broll, index) => {
        const hasMultipleBeats = brolls.length > 1;
        const earlyStart = Math.max(0, segment.durationSec * 0.08);
        const start = hasMultipleBeats
          ? broll.start
          : segment.lineNumber === 1 && index === 0
            ? 0
            : Math.min(broll.start, earlyStart);
        const nextStart = hasMultipleBeats ? brolls[index + 1]?.start : undefined;
        const maxHold = hasMultipleBeats
          ? options.denseDapital
            ? broll.mediaType === "video" || broll.mediaType === "gif" ? 6.2 : 5.8
            : broll.mediaType === "video" || broll.mediaType === "gif" ? 4.1 : 4.5
          : options.denseDapital
            ? broll.mediaType === "video" || broll.mediaType === "gif" ? 4.8 : 4.4
            : broll.mediaType === "video" || broll.mediaType === "gif" ? 3.6 : 3.0;
        const plannedEnd =
          hasMultipleBeats && typeof nextStart === "number"
            ? Math.min(options.denseDapital ? Math.max(start + 1.1, nextStart - 0.15) : nextStart, start + maxHold)
            : Math.min(broll.end + 0.25, start + maxHold);
        const end = Math.min(
          segment.durationSec,
          Math.max(start + 1.1, plannedEnd),
        );
        return {
          ...broll,
          start,
          end,
        };
      }), segment.durationSec);
      const covered = coveredBrolls[0] ?? null;
      return {
        ...segment,
        broll: covered,
        brolls: coveredBrolls,
      };
    }

    return segment;
  });
}

function openingVisualGate(segments: RenderedSegment[]): {
  openingVisualScore: number;
  openingVisualWarnings: string[];
} {
  let elapsedSec = 0;
  const openingBroll = segments
    .map((segment) => {
      const localBrolls = segmentBrolls(segment).map((broll) => ({
        segment,
        broll,
        start: elapsedSec + broll.start,
        end: elapsedSec + broll.end,
      }));
      elapsedSec += segment.durationSec;
      return localBrolls;
    })
    .flat()
    .filter((item) => item.start <= 5);

  if (openingBroll.length === 0) {
    return {
      openingVisualScore: 20,
      openingVisualWarnings: ["No B-roll appears in the first 5 seconds."],
    };
  }

  const warnings: string[] = [];
  let score = 45;
  const first = openingBroll.sort((left, right) => left.start - right.start)[0];
  const openingText = segments.slice(0, 3).map((segment) => segment.text).join(" ");
  const visualText = `${first.broll.title ?? ""} ${first.broll.query ?? ""} ${first.segment.text}`;
  const normalizedVisualText = normalizeForMatch(visualText);
  const overlapWords = normalizeForMatch(openingText)
    .split(/\s+/)
    .filter((word) => word.length >= 4 && normalizedVisualText.includes(word));

  if (first.start <= 1.2) {
    score += 18;
  } else {
    score -= 12;
    warnings.push(`Opening B-roll starts late at ${Math.round(first.start * 10) / 10}s.`);
  }

  const duration = Math.max(0, first.end - first.start);
  if (duration >= 1.4 && duration <= 4.5) {
    score += 10;
  } else {
    score -= 8;
    warnings.push(`Opening B-roll duration is awkward at ${Math.round(duration * 10) / 10}s.`);
  }

  if (first.broll.source === "generated" || first.broll.source === "manual") score += 10;
  if (
    (first.broll.source === "google" || first.broll.source === "brave") &&
    /\b(screenshot|post|github|linkedin|career|job|news|office|company|repo|profile)\b/i.test(visualText)
  ) {
    score += 10;
  }
  if (first.broll.source === "klipy" || first.broll.source === "giphy") score += 6;
  if (first.broll.url.startsWith("card://")) {
    score -= 25;
    warnings.push("Opening visual is a text/card fallback.");
  }

  if (overlapWords.length >= 2) score += 8;
  if (/\b(stock|portrait|headache|stress|generic|template|mockup|logo|icon|wallpaper)\b/i.test(visualText)) {
    score -= 14;
    warnings.push("Opening visual looks generic or stock-like.");
  }
  if (/\b(wait|what|no way|secret|trap|mistake|red flag|scam|lie|ghosted|rejected|cooked|broken|unfair)\b/i.test(openingText)) {
    score += 8;
  }

  return {
    openingVisualScore: Math.max(0, Math.min(100, Math.round(score))),
    openingVisualWarnings: warnings,
  };
}

function normalizeForCategory(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function visualSignature(segment: RenderedSegment): string | null {
  const broll = segment.broll;
  if (!broll) return null;
  if (broll.url.startsWith("card://")) return "text-card";
  const text = normalizeForCategory(`${broll.source} ${broll.mediaType} ${broll.title ?? ""} ${broll.query ?? ""}`);
  if (/\b(github|repo|leetcode|career|job|posting|linkedin|reddit|thread|screenshot|dashboard|app|website)\b/.test(text)) return "proof-screenshot";
  if (/\b(google|openai|microsoft|amazon|meta|apple|nvidia|anthropic|tesla|linkedin|reddit|github|leetcode|atlassian|databricks|salesforce|oracle|bloomberg|company|news|entity)\b/.test(text)) return "entity-news";
  if (/\b(live coding|coding|code|debug|terminal|ide|typing|computer|meltdown|leetcode|algorithm|two pointers|whiteboard|technical round|screen share)\b/.test(text)) return "coding-workflow";
  if (/\b(peter|stewie|reaction|shocked|confused|panic|mind|mindblown|facepalm|meme|thinking|realization|sideeye|side|npc|loop)\b/.test(text)) return "character-reaction";
  if (/\b(salary|money|cash|pay|offer|payout|bank|dollar|comp)\b/.test(text)) return "money";
  if (/\b(layoff|hiring|office|company|recruiter|interview|candidate|job)\b/.test(text)) return "job-market";
  if (/\b(phone|camera|recording|creator|video|audio|dataset|training data)\b/.test(text)) return "phone-creator";
  if (broll.source === "generated") return "generated-scene";
  return `${broll.source}-${broll.mediaType}`;
}

function brollQualityText(segment: RenderedSegment): string {
  return normalizeForCategory(
    [
      segment.broll?.source ?? "",
      segment.broll?.mediaType ?? "",
      segment.broll?.title ?? "",
      segment.broll?.query ?? "",
      segment.broll?.url ?? "",
      segment.text,
    ].join(" "),
  );
}

function isReactionBroll(segment: RenderedSegment): boolean {
  const text = brollQualityText(segment);
  if (/\b(live coding|coding|code|debug|terminal|ide|typing|computer|meltdown|leetcode|algorithm|two pointers|whiteboard|technical round|screen share)\b/.test(text)) {
    return false;
  }
  return /\b(klipy|giphy|tenor|reaction|peter|stewie|shocked|confused|panic|mind|mindblown|facepalm|meme|thinking|realization|sideeye|side|npc|loop|typing|meltdown|cooked)\b/.test(text);
}

function visualDiversityReport(segments: RenderedSegment[]): {
  visualDiversityScore: number;
  visualDiversityWarnings: string[];
} {
  const visualBeats = segments.flatMap((segment) =>
    segmentBrolls(segment).map((broll) => ({ segment, broll })),
  );
  const signatures = visualBeats
    .map((item) => visualSignature({ ...item.segment, broll: item.broll, brolls: [item.broll] }))
    .filter((signature): signature is string => Boolean(signature));
  if (signatures.length <= 1) {
    return {
      visualDiversityScore: signatures.length === 0 ? 35 : 55,
      visualDiversityWarnings: ["Not enough B-roll beats to evaluate visual variety."],
    };
  }

  const warnings: string[] = [];
  const counts = new Map<string, number>();
  let repeatedAdjacent = 0;
  let repeatedAdjacentUrl = 0;
  for (let index = 0; index < signatures.length; index++) {
    counts.set(signatures[index], (counts.get(signatures[index]) ?? 0) + 1);
    if (index > 0 && signatures[index] === signatures[index - 1]) {
      repeatedAdjacent += 1;
    }
    if (index > 0 && visualBeats[index]?.broll.url === visualBeats[index - 1]?.broll.url) {
      repeatedAdjacentUrl += 1;
    }
  }

  const dominant = [...counts.entries()].sort((left, right) => right[1] - left[1])[0];
  const dominantRatio = dominant ? dominant[1] / signatures.length : 0;
  const uniqueUrls = new Set(visualBeats.map((item) => item.broll.url).filter(Boolean));
  const duplicateUrlCount = Math.max(0, visualBeats.length - uniqueUrls.size);
  let score =
    100 -
    repeatedAdjacent * 14 -
    repeatedAdjacentUrl * 24 -
    duplicateUrlCount * 18 -
    Math.max(0, dominantRatio - 0.45) * 80;
  if (counts.size >= 4) score += 8;
  if (counts.size <= 2 && signatures.length >= 5) {
    score -= 18;
    warnings.push("B-roll uses too few visual categories.");
  }
  if (uniqueUrls.size < 4 && visualBeats.length >= 5) {
    score -= 16;
    warnings.push(`B-roll uses only ${uniqueUrls.size} unique visual assets.`);
  }
  if (duplicateUrlCount > 0) {
    warnings.push(`${duplicateUrlCount} B-roll beats reuse the exact same asset.`);
  }
  if (dominant && dominantRatio > 0.55) {
    warnings.push(`B-roll overuses ${dominant[0]} visuals.`);
  }
  if (repeatedAdjacentUrl > 0) {
    warnings.push(`${repeatedAdjacentUrl} adjacent B-roll beats reuse the exact same asset.`);
  }
  if (repeatedAdjacent > 0) {
    warnings.push(`${repeatedAdjacent} adjacent B-roll beats repeat the same visual category.`);
  }

  return {
    visualDiversityScore: Math.max(0, Math.min(100, Math.round(score))),
    visualDiversityWarnings: warnings.slice(0, 4),
  };
}

function validateMp3Bytes(bytes: Buffer): boolean {
  if (bytes.length < 3) return false;
  // ID3-tagged MP3
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  // Raw MP3 frame sync: 0xFF followed by 0xE0–0xFF
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true;
  return false;
}

async function measureMp3DurationSec(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const parsed = parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

const HIGHLIGHT_COLORS = ["#EF4444", "#22C55E", "#3B82F6", "#F59E0B", "#A855F7"];
const GENERATE_CONCURRENCY = 1;
const PUBLIC_GENERATED_BACKGROUNDS_DIR = path.join(
  process.cwd(),
  "public",
  "generated",
  "backgrounds",
);
const LOCAL_BACKGROUND_QUALITY: Record<string, number> = {
  "background-020": 100,
  "background-024": 94,
  "background-032": 90,
  "background-030": 84,
  "background-043": 80,
  "background-015": 74,
  "background-019": 46,
  "background-022": 32,
  "background-033": 24,
};

function localBackgroundFileName(backgroundPath: string): string | null {
  if (!/^\/(?:Users|Volumes)\//.test(backgroundPath)) {
    return null;
  }
  const fileName = path.basename(backgroundPath);
  return /^background-[\w.-]+\.mp4$/i.test(fileName) ? fileName : null;
}

async function cacheLocalBackgroundPath(backgroundPath: string): Promise<string | null> {
  if (isRemoteBackgroundPath(backgroundPath)) {
    return backgroundPath;
  }

  const localFileName = localBackgroundFileName(backgroundPath);
  if (localFileName) {
    const generatedFilePath = path.join(GENERATED_BACKGROUNDS_DIR, localFileName);
    try {
      await stat(generatedFilePath);
      return generatedAssetUrl("backgrounds", localFileName);
    } catch {
    }

    try {
      await stat(backgroundPath);
      await mkdir(GENERATED_BACKGROUNDS_DIR, { recursive: true });
      await copyFile(backgroundPath, generatedFilePath);
      return generatedAssetUrl("backgrounds", localFileName);
    } catch {
      return null;
    }
  }

  const generatedFileName = generatedBackgroundFileName(backgroundPath);
  if (!generatedFileName) {
    return null;
  }

  const generatedFilePath = path.join(GENERATED_BACKGROUNDS_DIR, generatedFileName);
  try {
    await stat(generatedFilePath);
    return backgroundPath;
  } catch {
  }

  try {
    const bundledFilePath = path.join(PUBLIC_GENERATED_BACKGROUNDS_DIR, generatedFileName);
    await stat(bundledFilePath);
    await mkdir(GENERATED_BACKGROUNDS_DIR, { recursive: true });
    await copyFile(bundledFilePath, generatedFilePath);
    return backgroundPath;
  } catch {
  }

  return null;
}

async function cacheBackgroundVideo(
  background: MainCompositionInputProps["background"],
): Promise<MainCompositionInputProps["background"]> {
  if (!background) {
    return background;
  }

  const cachedFallback = async () => {
    try {
      await mkdir(GENERATED_BACKGROUNDS_DIR, { recursive: true });
      const files = (await readdir(GENERATED_BACKGROUNDS_DIR)).sort();
      return pickCachedBackgroundFallback({
        requested: background,
        cachedFiles: files,
        backgroundVideos: BACKGROUND_VIDEOS,
        qualityById: LOCAL_BACKGROUND_QUALITY,
      });
    } catch {
    }
    return null;
  };

  if (background.clips?.length) {
    // One missing clip must not abandon the whole (blacklist-filtered,
    // duration-aware) combo — that fallback froze a 40s cluely render on a
    // single 9.8s blacklisted clip (2026-07-06). Skip the missing clip; the
    // survivors still cover most of the duration and loop if short.
    const cachedClips: SelectedBackgroundClip[] = [];
    for (const clip of background.clips) {
      const cachedPath = await cacheLocalBackgroundPath(clip.path);
      if (!cachedPath) {
        console.warn(`[generate] Generated background clip ${clip.path} is missing; skipping it in the combo.`);
        continue;
      }
      cachedClips.push({ ...clip, path: cachedPath });
    }
    if (cachedClips.length === 0) {
      const fallback = await cachedFallback();
      console.warn(
        `[generate] All combo background clips missing; ${
          fallback ? `using cached fallback ${fallback.id}` : "using bundled fallback background"
        }`,
      );
      return fallback;
    }

    const firstClip = cachedClips[0];
    return {
      ...background,
      id: firstClip.id,
      path: firstClip.path,
      startSec: firstClip.startSec,
      durationSec: firstClip.durationSec,
      clips: cachedClips,
    };
  }

  const cachedPath = await cacheLocalBackgroundPath(background.path);
  if (cachedPath) {
    return { ...background, path: cachedPath };
  }

  const generatedFileName = generatedBackgroundFileName(background.path);
  if (generatedFileName) {
    try {
      const fallback = await cachedFallback();
      console.warn(
        `[generate] Generated background ${generatedFileName} is missing; ${
          fallback ? `using cached fallback ${fallback.id}` : "using bundled fallback background"
        }`,
      );
      return fallback;
    } catch {
      return null;
    }
  }

  // Backgrounds are local-only now; any other shape goes to the local fallback.
  return (await cachedFallback()) ?? background;
}

function resolveHighlightIndices(
  rawWords: Array<{ text: string; start: number; end: number }>,
  phrases: string[],
): Map<number, string> {
  const highlighted = new Map<number, string>();
  const normalizedWords = rawWords.map((word) => normalizeForMatch(word.text));

  phrases.slice(0, HIGHLIGHT_COLORS.length).forEach((phrase, phraseIndex) => {
    const color = HIGHLIGHT_COLORS[phraseIndex];
    const tokens = phrase
      .split(/\s+/)
      .map((token) => normalizeForMatch(token))
      .filter(Boolean);

    if (tokens.length === 0) {
      return;
    }

    let matched = false;
    for (
      let startIndex = 0;
      startIndex <= normalizedWords.length - tokens.length;
      startIndex++
    ) {
      let ok = true;
      for (let offset = 0; offset < tokens.length; offset++) {
        if (normalizedWords[startIndex + offset] !== tokens[offset]) {
          ok = false;
          break;
        }
      }

      if (ok) {
        for (let offset = 0; offset < tokens.length; offset++) {
          highlighted.set(startIndex + offset, color);
        }
        matched = true;
        break;
      }
    }

    if (!matched && tokens.length === 1) {
      normalizedWords.forEach((word, index) => {
        if (word === tokens[0]) {
          highlighted.set(index, color);
        }
      });
    }
  });

  return highlighted;
}

function encodeSse(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

function selectedBrollMap(value: unknown): Map<number, RenderedBroll> {
  const items = Array.isArray(value) ? value : [];
  const result = new Map<number, RenderedBroll>();
  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const lineNumber = Number(record.lineNumber);
    const url = typeof record.url === "string" ? record.url.trim() : "";
    if (!Number.isFinite(lineNumber) || lineNumber <= 0 || !url) {
      continue;
    }
    const mediaType =
      record.mediaType === "gif" || record.mediaType === "video"
        ? record.mediaType
        : "image";
    const source =
      record.provider === "google" ||
      record.provider === "brave" ||
      record.provider === "klipy" ||
      record.provider === "giphy" ||
      record.provider === "manual"
        ? record.provider
        : record.aiGenerated === true
          ? "generated"
          : "manual";
    result.set(Math.floor(lineNumber), {
      url,
      start: 0,
      end: 3.2,
      source,
      mediaType,
      query: typeof record.query === "string" ? record.query : undefined,
      title: typeof record.title === "string" ? record.title : undefined,
      attributionUrl: typeof record.sourceUrl === "string" ? record.sourceUrl : undefined,
      attributionSource: typeof record.attributionSource === "string" ? record.attributionSource : undefined,
      reactionCategory: typeof record.reactionCategory === "string" ? record.reactionCategory : undefined,
    });
  }
  return result;
}

async function filterSelectedBrollMapForPreview(
  selectedBrolls: Map<number, RenderedBroll>,
): Promise<{
  selectedBrolls: Map<number, RenderedBroll>;
  skipped: GenerateQualityReport["brollSkipped"];
}> {
  if (selectedBrolls.size === 0) {
    return { selectedBrolls, skipped: [] };
  }

  const entries = Array.from(selectedBrolls.entries());
  const preflight = await preflightStudioMedia(entries.map(([lineNumber, broll]) => ({
    lineNumber,
    url: broll.url,
    mediaType: broll.mediaType,
    title: broll.title,
  })));
  if (preflight.ok) {
    return { selectedBrolls, skipped: [] };
  }

  const failed = new Set(
    preflight.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => `${issue.lineNumber}:${issue.url}`),
  );
  const filtered = new Map<number, RenderedBroll>();
  for (const [lineNumber, broll] of entries) {
    if (!failed.has(`${lineNumber}:${broll.url}`)) {
      filtered.set(lineNumber, broll);
    }
  }

  return {
    selectedBrolls: filtered,
    skipped: preflight.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => ({
        lineNumber: issue.lineNumber,
        reason: `Skipped invalid selected B-roll before preview: ${issue.title ?? issue.url} (${issue.message})`,
      })),
  };
}

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: {
    companyId?: unknown;
    script?: string;
    sourceUrl?: string;
    postText?: string;
    variantId?: unknown;
    enableBroll?: boolean;
    sourcePlatform?: unknown;
    accountId?: unknown;
    creativeMode?: unknown;
    enableCreativeDiversity?: unknown;
    recordCreativeUsage?: unknown;
    smoke?: unknown;
    scope?: unknown;
    selectedBrolls?: unknown;
    sourceMedia?: unknown;
    scriptMode?: unknown;
    brollMode?: unknown;
    qualityContract?: unknown;
    /** No-spend server authority lookup used by the batch CLI before it
     * decides whether an existing render is a valid cache hit. */
    preflightOnly?: unknown;
    /** Pins the actual generation to the exact no-spend preflight result. */
    authoritativeContractDigest?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Body must be JSON with a `script` field." },
      { status: 400 },
    );
  }

  if (typeof body.script !== "string" || body.script.trim() === "") {
    return NextResponse.json(
      { error: "`script` must be a non-empty string." },
      { status: 400 },
    );
  }
  const script = body.script;

  const company = resolveCompanyConfig(body.companyId);
  if (!company) {
    return NextResponse.json(
      { error: companyIdErrorMessage() },
      { status: 400 },
    );
  }
  const { loadBrandPlaybook } = await import("@/lib/brandPlaybook");
  const activeBrandPlaybook = loadBrandPlaybook(company.id);
  const segmentPacing: SegmentPacing | undefined = activeBrandPlaybook?.pacing;

  if (!isSafeVariantId(body.variantId)) {
    return NextResponse.json(
      { error: "`variantId` must be a lowercase slug." },
      { status: 400 },
    );
  }
  const variantId = body.variantId;
  const sourcePlatform =
    typeof body.sourcePlatform === "string" ? body.sourcePlatform : null;
  const accountId = typeof body.accountId === "string" ? body.accountId : null;
  const useCreativeDiversity =
    body.creativeMode === "diverse" || body.enableCreativeDiversity === true;
  const shouldRecordCreativeUsage =
    useCreativeDiversity &&
    body.recordCreativeUsage !== false &&
    body.smoke !== true &&
    body.scope !== "smoke";
  const selectedBrollPreflight = await filterSelectedBrollMapForPreview(selectedBrollMap(body.selectedBrolls));
  const selectedBrolls = selectedBrollPreflight.selectedBrolls;
  const sourceMedia = normalizeSourceMedia(body.sourceMedia);
  const fastLibraryBroll = isFastLibraryBrollMode(body.brollMode);
  const requestedScriptMode = isScriptMode(body.scriptMode) ? body.scriptMode : undefined;
  const isGoldenExclusiveCompany = company.id === "dapital" || company.id === "cluely";
  const hasAdIntent = textMentionsCompany(script, company) || textLooksLikeCta(script);
  const requiresExclusiveQualityPreflight = isGoldenExclusiveCompany && (
    requestedScriptMode !== "technical_explainer" || hasAdIntent
  );

  if (
    isGoldenExclusiveCompany &&
    requestedScriptMode === "technical_explainer" &&
    hasAdIntent
  ) {
    return NextResponse.json(
      {
        error: "Branded Dapital/Cluely scripts cannot use technical_explainer to bypass the exclusive quality contract.",
        code: "EXCLUSIVE_SCRIPT_MODE_MISMATCH",
      },
      { status: 422 },
    );
  }

  if (requiresExclusiveQualityPreflight && body.enableBroll === false) {
    return NextResponse.json(
      {
        error: "Dapital/Cluely soft-ad renders require approved B-roll; enableBroll=false is not allowed.",
        code: "EXCLUSIVE_BROLL_REQUIRED",
      },
      { status: 422 },
    );
  }

  let parsed: InputSegment[];
  try {
    parsed = parseScript(script);
    if (!requiresExclusiveQualityPreflight) {
      parsed = ensureDapitalFinalCta(parsed, company.id, requestedScriptMode);
    }
  } catch (error) {
    if (error instanceof ScriptParseError) {
      return NextResponse.json(
        {
          error: error.message,
          lineNumber: error.lineNumber,
          rawLine: error.rawLine,
        },
        { status: 400 },
      );
    }
    throw error;
  }

  if (parsed.length === 0) {
    return NextResponse.json(
      { error: "Script parsed to zero segments. Did you paste any lines?" },
      { status: 400 },
    );
  }

  let authoritativeQualityContract: ExclusiveVisualContract | undefined;
  let authoritativeQualityContractAuthority: ExclusiveVisualContractAuthority | undefined;
  if (requiresExclusiveQualityPreflight) {
    if (body.qualityContract !== undefined && !isExclusiveVisualContract(body.qualityContract)) {
      return NextResponse.json(
        {
          error: "qualityContract is malformed.",
          code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
        },
        { status: 422 },
      );
    }
    const submittedContract = isExclusiveVisualContract(body.qualityContract)
      ? body.qualityContract
      : undefined;
    // Rebuild from the server's current asset inventory. The caller's
    // contract is transport metadata, not authority, and sourceUrl/postText
    // are deliberately not treated as trusted evidence receipts.
    try {
      authoritativeQualityContract = await rebuildExclusiveRenderQualityContract({
        companyId: company.id,
        script,
        scriptMode: requestedScriptMode,
        enableBroll: body.enableBroll !== false,
        submittedContract,
        referenceId: submittedContract?.referenceId ?? "runtime",
      });
    } catch (error) {
      if (error instanceof ExclusiveRenderPreflightError) {
        return NextResponse.json(
          { error: error.message, code: error.code, issues: error.issues },
          { status: 422 },
        );
      }
      throw error;
    }
    if (!authoritativeQualityContract) {
      return NextResponse.json(
        {
          error: "Exclusive script did not produce a server-owned visual contract.",
          code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
        },
        { status: 422 },
      );
    }
    authoritativeQualityContractAuthority = createExclusiveVisualContractAuthority(
      authoritativeQualityContract,
    );
    if (
      body.authoritativeContractDigest !== undefined &&
      (typeof body.authoritativeContractDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(body.authoritativeContractDigest))
    ) {
      return NextResponse.json(
        {
          error: "authoritativeContractDigest must be a lowercase SHA-256 digest.",
          code: "EXCLUSIVE_VISUAL_CONTRACT_DIGEST_INVALID",
        },
        { status: 422 },
      );
    }
    if (
      typeof body.authoritativeContractDigest === "string" &&
      body.authoritativeContractDigest !== authoritativeQualityContractAuthority.digest
    ) {
      return NextResponse.json(
        {
          error: "Approved visual inventory changed after preflight; request a fresh no-spend contract before generating.",
          code: "EXCLUSIVE_VISUAL_CONTRACT_CHANGED",
        },
        { status: 409 },
      );
    }
  }

  if (body.preflightOnly === true) {
    if (!authoritativeQualityContractAuthority) {
      return NextResponse.json(
        {
          error: "No-spend visual contract preflight is only available for production-quality Dapital/Cluely scripts.",
          code: "EXCLUSIVE_VISUAL_PREFLIGHT_NOT_REQUIRED",
        },
        { status: 422 },
      );
    }
    return NextResponse.json({
      ok: true,
      authoritativeQualityContract: authoritativeQualityContractAuthority,
    });
  }

  const scopedVariantId = getCompanyScopedVariantId(company.id, variantId);
  const generationLock = await acquireExclusiveGenerationLock({ scopedVariantId });
  if (!generationLock.acquired) {
    return NextResponse.json({
      error: `Generation for ${scopedVariantId} is already in progress.`,
      code: "GENERATION_IN_PROGRESS",
    }, { status: 409 });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      req.signal.addEventListener("abort", () => {
        closed = true;
      });
      const send = (event: string, data: unknown): boolean => {
        if (closed) {
          return false;
        }
        try {
          controller.enqueue(encodeSse(event, data));
          return true;
        } catch {
          closed = true;
          return false;
        }
      };
      const close = () => {
        if (closed) {
          return;
        }
        closed = true;
        try {
          controller.close();
        } catch {
        }
      };

      try {
        await ensureGeneratedDirs();
        if (authoritativeQualityContractAuthority) {
          // Persist the server authority after the scoped generation lock is
          // owned but before planning, TTS, or AI media can spend anything.
          await writeGeneratedJsonAtomically(
            getGeneratedQualityContractPath(company.id, variantId),
            authoritativeQualityContractAuthority,
          );
          send("authority", authoritativeQualityContractAuthority);
        }
        send("progress", { stage: "planning", progress: 0.05 });
        const recentCreativeUsage = useCreativeDiversity
          ? readRecentCreativeUsage({
              companyId: company.id,
              limit: 100,
            })
          : [];
        const visualProfile = useCreativeDiversity
          ? createCreativeProfile({
              companyId: company.id,
              variantId,
              platform: sourcePlatform,
              accountId,
              recentUsage: recentCreativeUsage,
            })
          : undefined;

        let planned = fastLibraryBroll
          ? buildFastLibraryPlan(parsed, company, requestedScriptMode ?? "technical_explainer")
          : await planSegments(parsed, company, requestedScriptMode);
        let scriptMode = requestedScriptMode ?? planned.find((segment) => segment.scriptMode)?.scriptMode ?? inferScriptMode(planned);
        planned = planned.map((segment) => ({ ...segment, scriptMode }));
        if (body.enableBroll !== false && !fastLibraryBroll) {
          send("progress", { stage: "broll-director", progress: 0.08 });
          planned = await applyBrollDirector({ segments: planned, company, scriptMode });
          scriptMode = requestedScriptMode ?? planned.find((segment) => segment.scriptMode)?.scriptMode ?? inferScriptMode(planned);
          planned = planned.map((segment) => ({ ...segment, scriptMode }));
        }
        planned = enforceBrollQualityRepairs(planned, company, scriptMode)
          .map((segment) => ({ ...segment, scriptMode }));
        const plannedVisualBeats = planned.reduce(
          (sum, segment) => sum + (segment.brollPlans?.length ?? (segment.brollPlan ? 1 : 0)),
          0,
        );
        const sopCompliance = buildSopComplianceReport({
          plannedSegments: planned,
          company,
          scriptMode,
        });
        const rendered: Array<RenderedSegment | null> = new Array(planned.length).fill(null);
        const usedBrollUrls = new Set<string>();
        const usedReactionCategories = new Set<string>();
        const brollSkipped: GenerateQualityReport["brollSkipped"] = [...selectedBrollPreflight.skipped];
        const ttsNormalizations: GenerateQualityReport["ttsNormalizations"] = [];
        const captionWarnings: GenerateQualityReport["captionWarnings"] = [];

        for (let start = 0; start < planned.length; start += GENERATE_CONCURRENCY) {
          const batch = planned.slice(start, start + GENERATE_CONCURRENCY);
          const batchResults = await Promise.all(
            batch.map(async (segment, batchIndex) => {
              const index = start + batchIndex;
              const preparedText = prepareTtsText(segment.text);
              if (preparedText.changes.length > 0) {
                ttsNormalizations.push({
                  lineNumber: segment.lineNumber,
                  changes: preparedText.changes,
                });
              }
              const character = getCharacter(segment.speaker);
              if (!character) {
                throw new Error(`Unknown speaker "${segment.speaker}" slipped past planning.`);
              }

              send("progress", {
                stage: "audio",
                segment: index + 1,
                total: planned.length,
                progress: 0.1 + (index / planned.length) * 0.7,
              });

              let speech = await synthesizeSpeechDetailed({
                text: preparedText.spokenText,
                voice: character.voice,
              });
              const fileName = generatedSegmentAudioFileName({
                scopedVariantId,
                segmentIndex: index,
                speaker: segment.speaker,
                spokenText: preparedText.spokenText,
                voiceVariation: visualProfile?.voiceVariation,
              });
              const filePath = path.join(GENERATED_AUDIO_DIR, fileName);
              let mp3 = await writeSpeechAudioWithVoiceVariation({
                audio: speech.audio,
                outputPath: filePath,
                variationId: visualProfile?.voiceVariation,
              });
              const audioUrl = generatedAssetUrl("audio", fileName);

              if (!validateMp3Bytes(mp3)) {
                console.warn(`[generate] TTS returned invalid audio for segment ${index + 1} (${mp3.length}B), skipping segment.`);
                return { index, result: null };
              }

              // Give the clipped last word its tail room before measuring. The
              // measured duration already includes this MP3 tail, so only the
              // inter-segment pause is added below.
              const tailPaddingSec = resolveTailPaddingSec(segmentPacing);
              let tailPadded = await padMp3TrailingSilence(filePath, tailPaddingSec);

              let measuredSec = await measureMp3DurationSec(filePath);
              if (measuredSec === null) {
                throw new Error(`Generated audio for line ${segment.lineNumber} could not be duration-checked. Install ffprobe or regenerate the audio before previewing.`);
              }

              // Degraded-TTS self-heal (not a gate): a transiently unhealthy
              // backend returns 200 audio with aberrant prosody — dragging
              // pauses or truncation show up as an absurd chars-per-second
              // ratio. Resynthesize once and keep the second take either way.
              const spokenChars = preparedText.spokenText.replace(/\s+/g, " ").trim().length;
              const charsPerSec = measuredSec > 0.2 ? spokenChars / measuredSec : Number.POSITIVE_INFINITY;
              if (spokenChars >= 40 && (charsPerSec < 6 || charsPerSec > 30)) {
                console.warn(
                  `[generate] segment ${index + 1} audio duration looks degraded (${spokenChars} chars in ${measuredSec.toFixed(2)}s); resynthesizing once`,
                );
                try {
                  speech = await synthesizeSpeechDetailed({
                    text: preparedText.spokenText,
                    voice: character.voice,
                  });
                  const retryMp3 = await writeSpeechAudioWithVoiceVariation({
                    audio: speech.audio,
                    outputPath: filePath,
                    variationId: visualProfile?.voiceVariation,
                  });
                  if (validateMp3Bytes(retryMp3)) {
                    mp3 = retryMp3;
                    tailPadded = await padMp3TrailingSilence(filePath, tailPaddingSec);
                    const remeasured = await measureMp3DurationSec(filePath);
                    if (remeasured !== null) measuredSec = remeasured;
                  }
                } catch (resynthError) {
                  console.warn(
                    `[generate] degraded-audio resynthesis failed; keeping the first take:`,
                    resynthError instanceof Error ? resynthError.message.slice(0, 160) : resynthError,
                  );
                }
              }

              // A transcription failure must not kill the whole generation. When the
              // TTS provider gives no word timings and Whisper is unavailable, fall back
              // to empty timings — alignCaptionWordsToTimings then distributes caption
              // words evenly across the measured audio duration.
              let timedWords = speech.words ?? [];
              if (speech.words == null) {
                try {
                  timedWords = await transcribeWords(mp3);
                } catch (error) {
                  console.warn(
                    `[generate] Whisper transcription failed for segment ${index + 1}; using evenly distributed caption timing instead:`,
                    error instanceof Error ? error.message : String(error),
                  );
                  timedWords = [];
                }
              }
              const alignedWords = alignCaptionWordsToTimings(
                preparedText.captionText,
                timedWords,
                preparedText.tokenMap,
                measuredSec ?? undefined,
              );
              for (const warning of detectTtsCaptionWarnings(alignedWords)) {
                captionWarnings.push({
                  lineNumber: segment.lineNumber,
                  warning,
                });
              }
              const highlightIndices = resolveHighlightIndices(
                alignedWords,
                segment.highlightPhrases,
              );
              const words = alignedWords.map((word, wordIndex) => ({
                ...word,
                highlighted: highlightIndices.has(wordIndex) ? true : undefined,
                highlightColor: highlightIndices.get(wordIndex),
              }));

              const durationSec = measuredSec !== null
                ? measuredSec + (tailPadded ? 0 : tailPaddingSec) + resolveInterSegmentPauseSec(segmentPacing)
                : resolveSegmentDurationSec(words, segmentPacing);

              const selectedBroll = selectedBrolls.get(segment.lineNumber);
              const skipLegacyExclusiveBroll =
                scriptMode !== "technical_explainer" &&
                (company.id === "dapital" || company.id === "cluely");
              const brolls = body.enableBroll === false || skipLegacyExclusiveBroll
                ? []
                : fastLibraryBroll
                  ? [resolveFastLibraryBroll(segment, company, durationSec)].filter(
                      (item): item is RenderedBroll => item !== null,
                    )
                : selectedBroll
                  ? [{
                      ...selectedBroll,
                      end: Math.min(durationSec, Math.max(1.1, selectedBroll.end)),
                    }]
                  : await (async () => {
                    send("progress", {
                      stage: "broll",
                      segment: index + 1,
                      total: planned.length,
                      progress: 0.15 + (index / planned.length) * 0.75,
                    });
                    return resolveBrollsForSegment({
                      segment,
                      words,
                      durationSec,
                      company,
                      usedBrollUrls: new Set(usedBrollUrls),
                      usedReactionCategories: new Set(usedReactionCategories),
                      visualStyle: visualProfile,
                      sourceMedia,
                    });
                  })();
              const broll: RenderedBroll | null = brolls.length > 0 ? brolls[0] : null;
              return {
                index,
                result: {
                  id: segment.id,
                  lineNumber: segment.lineNumber,
                  text: preparedText.captionText,
                  scriptMode: segment.scriptMode ?? scriptMode,
                  speaker: segment.speaker,
                  speakerSource: segment.speakerSource,
                  highlightPhrases: segment.highlightPhrases,
                  highlightSource: segment.highlightSource,
                  audioUrl,
                  durationSec,
                  broll,
                  brolls,
                  words,
                } satisfies RenderedSegment,
              };
            }),
          );

          for (const item of batchResults) {
            if (item.result !== null) {
              const uniqueBrolls: RenderedBroll[] = [];
              const allowReuse = allowsIntentionalBrollReuse(planned[item.index], company);
              for (const broll of segmentBrolls(item.result)) {
                if (usedBrollUrls.has(broll.url) && !allowReuse) {
                  brollSkipped.push({
                    lineNumber: item.result.lineNumber,
                    reason: `Skipped duplicate B-roll asset: ${broll.title ?? broll.url}`,
                  });
                  continue;
                }
                if (broll.reactionCategory && usedReactionCategories.has(broll.reactionCategory)) {
                  brollSkipped.push({
                    lineNumber: item.result.lineNumber,
                    reason: `Skipped repeated reaction category: ${broll.reactionCategory}`,
                  });
                  continue;
                }
                uniqueBrolls.push(broll);
                usedBrollUrls.add(broll.url);
                if (broll.reactionCategory) {
                  usedReactionCategories.add(broll.reactionCategory);
                }
              }

              if (
                uniqueBrolls.length === 0 &&
                body.enableBroll !== false &&
                !fastLibraryBroll &&
                company.id !== "dapital" &&
                company.id !== "cluely" &&
                (planned[item.index]?.brollPlans?.length || planned[item.index]?.brollPlan)
              ) {
                const retryBrolls = await resolveBrollsForSegment({
                  segment: planned[item.index],
                  words: item.result.words,
                  durationSec: item.result.durationSec,
                  company,
                  usedBrollUrls: new Set(usedBrollUrls),
                  usedReactionCategories: new Set(usedReactionCategories),
                  visualStyle: visualProfile,
                  sourceMedia,
                });
                for (const retryBroll of retryBrolls) {
                  if (usedBrollUrls.has(retryBroll.url) && !allowReuse) {
                    continue;
                  }
                  if (retryBroll.reactionCategory && usedReactionCategories.has(retryBroll.reactionCategory)) {
                    continue;
                  }
                  uniqueBrolls.push(retryBroll);
                  usedBrollUrls.add(retryBroll.url);
                  if (retryBroll.reactionCategory) {
                    usedReactionCategories.add(retryBroll.reactionCategory);
                  }
                }
              }

              if (uniqueBrolls.length > 0) {
                item.result.brolls = uniqueBrolls;
                item.result.broll = uniqueBrolls[0] ?? null;
              } else {
                item.result.brolls = [];
                item.result.broll = null;
                if (body.enableBroll !== false && planned[item.index]?.brollPlan) {
                  brollSkipped.push({
                    lineNumber: item.result.lineNumber,
                    reason: `Skipped ${planned[item.index].brollPlan!.visualType} B-roll: no safe high-quality visual found.`,
                  });
                }
              }
            }
            rendered[item.index] = item.result;
          }
        }

        const response: GenerateResponse = {
          fps: 30,
          companyId: company.id,
          companyAssetFolder: company.assetFolder,
          playbackRates: activeBrandPlaybook?.playbackRates,
          scriptMode,
          background: null,
          authoritativeQualityContract: authoritativeQualityContractAuthority,
          segments: body.enableBroll === false
            ? rendered.filter((segment): segment is RenderedSegment => segment !== null)
            : extendBrollCoverage(
                rendered.filter((segment): segment is RenderedSegment => segment !== null),
                { denseDapital: company.id === "dapital" },
              ),
          qualityReport: {
            brollSkipped,
            ttsNormalizations,
            captionWarnings,
            sopCompliance,
          },
        };

        const frameProps = toFrameSegments(response);
        const coverage = captionCoverageReport(frameProps);
        const resolvedBroll = response.segments.flatMap((segment) =>
          segmentBrolls(segment).map((broll) => ({
            ...segment,
            broll,
            brolls: [broll],
          })),
        );
        response.qualityReport!.captionWarnings = [
          ...captionWarnings,
          ...frameProps.segments.flatMap((segment) =>
          segment.captionGroups
            .filter((group) => (
              group.layout.tooDense ||
              group.endFrame - group.startFrame < 18 ||
              group.endFrame - group.startFrame > 110
            ))
            .map((group) => ({
              lineNumber: segment.lineNumber,
              warning: group.layout.tooDense
                ? `Dense caption group: "${group.text}"`
                : group.endFrame - group.startFrame > 110
                  ? `Long caption hold: "${group.text}"`
                  : `Short caption display: "${group.text}"`,
            })),
          ),
          ...(coverage.gapFrames > 0 || coverage.emptyCaptionSegments > 0
            ? [{
                lineNumber: 0,
                warning: `Caption coverage low: ${coverage.coveragePercent}% with ${coverage.gapFrames} uncovered frames`,
              }]
            : []),
        ];
        response.qualityReport!.captionCoverage = coverage;
        response.qualityReport!.brollAssetQa = buildBrollAssetQaReport({
          segments: response.segments,
          company,
          sopCompliance,
        });
        const cardBroll = resolvedBroll.filter((segment) => segment.broll?.url.startsWith("card://"));
        const genericCardCount = cardBroll.filter((segment) => isGenericCardUrl(segment.broll!.url)).length;
        const generatedBrollCount = resolvedBroll.filter((segment) => segment.broll?.source === "generated").length;
        const dataVisualCount = resolvedBroll.filter((segment) => {
          const kind = segment.broll?.url ? cardKindFromUrl(segment.broll.url) : null;
          return kind === "data_card" || /\b(data|salary|jobs?|layoffs?|percent|dollars?|ranking|headcount)\b/i.test(`${segment.broll?.title ?? ""} ${segment.broll?.query ?? ""}`);
        }).length;
        const reactionVisualCount = resolvedBroll.filter((segment) =>
          isReactionBroll(segment) ||
          (segment.broll?.url ? cardKindFromUrl(segment.broll.url) === "reaction_card" : false),
        ).length;
        const entityVisualCount = resolvedBroll.filter((segment) =>
          /\b(microsoft|nvidia|amazon|google|meta|openai|anthropic|atlassian|luel|kled|paypal|venmo|scale ai|hugging face|databricks|github|linkedin|sam altman|andrew ng|company|logo|news|posting|careers|dataset|training data|camera roll|payout)\b/i.test(
            `${segment.broll?.title ?? ""} ${segment.broll?.query ?? ""}`,
          ),
        ).length;
        const meaningfulVisualBeats = Math.max(
          0,
          resolvedBroll.length - genericCardCount,
        );
        const brollQualityScore = Math.max(
          0,
          Math.min(
            100,
            meaningfulVisualBeats * 22 +
              entityVisualCount * 8 +
              dataVisualCount * 8 +
              reactionVisualCount * 6 -
              genericCardCount * 40,
          ),
        );
        const brollDistribution = brollDistributionReport(response.segments);
        const maxVisualGapSeconds = brollDistribution.maxGapSeconds;
        const openingVisual = openingVisualGate(response.segments);
        const visualDiversity = visualDiversityReport(response.segments);
        const styleWarnings = brollStyleWarnings({
          distribution: brollDistribution,
          resolvedCount: resolvedBroll.length,
          cardCount: cardBroll.length,
          generatedCount: generatedBrollCount,
          meaningfulVisualBeats,
        });
        response.qualityReport!.visualBeats = {
          planned: plannedVisualBeats,
          resolved: resolvedBroll.length,
          fallbackCards: cardBroll.length,
          meaningfulVisualBeats,
          genericCardCount,
          entityVisualCount,
          dataVisualCount,
          reactionVisualCount,
          brollQualityScore,
          brollDistribution,
          maxVisualGapSeconds,
          brollStyleWarnings: styleWarnings,
          openingVisualScore: openingVisual.openingVisualScore,
          openingVisualWarnings: openingVisual.openingVisualWarnings,
          visualDiversityScore: visualDiversity.visualDiversityScore,
          visualDiversityWarnings: visualDiversity.visualDiversityWarnings,
        };
        const preferredSeries = activeBrandPlaybook?.backgroundSeries;
        // PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1): seeds
        // the previously random background tie-breaks with the variantId and
        // stamps the flag into the persisted props so the composition's
        // motion-seed lever is reproducible from props alone. Flag off =
        // byte-identical props and legacy random tie-breaks.
        const diversifyOpening = isOpeningDiversificationEnabled();
        response.background = useCreativeDiversity && visualProfile
          ? selectRandomBackgroundVideo({
              companyId: company.id,
              fps: response.fps,
              segments: frameProps.segments,
              profileSlot: visualProfile.profileSlot,
              recentUsage: recentCreativeUsage,
              preferredSeries,
              ...(diversifyOpening ? { diversifySeedKey: variantId } : {}),
            })
          : selectStandardBackgroundVideo({
              companyId: company.id,
              fps: response.fps,
              segments: frameProps.segments,
            });
        response.background = await cacheBackgroundVideo(response.background);
        if (useCreativeDiversity && visualProfile) {
          response.visualStyle = attachBackgroundToStyle({
            companyId: company.id,
            visualStyle: visualProfile,
            background: response.background,
            recentUsage: recentCreativeUsage,
          });
          response.qualityReport!.creativeDiversity = {
            profileSlot: response.visualStyle.profileSlot,
            creativeFingerprint: response.visualStyle.creativeFingerprint,
            creativeDiversityScore: response.visualStyle.creativeDiversityScore,
            duplicateRisk: response.visualStyle.duplicateRisk,
            backgroundId: response.visualStyle.backgroundId,
            layout: response.visualStyle.captionPreset,
            characterPreset: response.visualStyle.characterPreset,
            stewieAssetVariant: response.visualStyle.stewieAssetVariant,
            stewieAssetFile: response.visualStyle.stewieAssetFile,
            brollStyle: response.visualStyle.brollStyle,
            voiceVariation: response.visualStyle.voiceVariation,
          };
        }
        let renderProps: MainCompositionInputProps = {
          ...frameProps,
          background: response.background,
          visualStyle: response.visualStyle,
          ...(diversifyOpening ? { diversifyOpening: true } : {}),
        };
        renderProps = await applyExclusiveBeatPipeline({
          companyId: company.id,
          enableBroll: body.enableBroll !== false,
          scriptMode,
          script,
          segments: planned,
          props: renderProps,
          qualityContract: authoritativeQualityContract,
        });
        if (response.qualityReport && renderProps.qualityReport?.brollAssetQa) {
          // The SSE payload and persisted Remotion props must describe the
          // same post-pipeline asset state. Otherwise the UI reports the
          // deliberately empty legacy resolver while production renders the
          // exclusive beat assets.
          response.qualityReport.brollAssetQa = renderProps.qualityReport.brollAssetQa;
        }

        const variantPath = getGeneratedPropsPath(company.id, variantId);
        await writeGeneratedJsonAtomically(variantPath, renderProps);
        if (shouldRecordCreativeUsage) {
          recordCreativeUsage({
            companyId: company.id,
            variantId,
            visualStyle: renderProps.visualStyle,
          });
        }
        await updateHistorySelection({
          companyId: company.id,
          sourceUrl: body.sourceUrl ?? null,
          postText: body.postText ?? null,
          selectedScript: script,
        });

        send("done", response);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        send("error", { message });
      } finally {
        await generationLock.release();
        close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export const POST = auditedOperatorRoute(post);
