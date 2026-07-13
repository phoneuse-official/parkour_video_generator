import "server-only";

import { createHash } from "node:crypto";

import {
  classifyEvidenceExpectation,
  defaultCtaTokens,
} from "@/lib/beatTimeline";
import {
  dapitalCandidateSemanticRelevance,
  listDapitalLibraryCandidatesForSlot,
  type BrandLibraryCompanyId,
  type DapitalCandidateSemanticRelevance,
  type DapitalLibraryCandidateSummary,
  type DapitalLibrarySlot,
} from "@/lib/dapitalBrollLibrary";
import { parseScript } from "@/lib/parseScript";
import { sourceFreeInventoryLexicalIssues } from "@/lib/exclusiveSourceFreeLexical";
import type { EvidenceExpectation, PlannedSegment } from "@/lib/types";

export type ExclusiveVisualExpectation = EvidenceExpectation;

export const EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION = "dynamic-multi-ai-v1" as const;
export type ExclusiveVisualAuthoringPlanVersion =
  typeof EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION;

export type ExclusiveVisualContractLine = {
  lineNumber: number;
  spokenText: string;
  expectation: ExclusiveVisualExpectation;
  slot: DapitalLibrarySlot;
  visualIntent: string;
  approvedFactId?: string;
  sourceReceiptId?: string;
  assetIds: string[];
  allowAiConcept: boolean;
  /** A short semantic reaction/confirmation that intentionally returns to
   * character + captions + gameplay. It consumes no gallery or paid AI. */
  continuePreviousVisual?: boolean;
};

export type ExclusiveVisualContract = {
  version: "golden-v1";
  companyId: string;
  referenceId: string;
  scriptSha256: string;
  approved: boolean;
  errors: string[];
  lines: ExclusiveVisualContractLine[];
  /** Present on newly supplied Exclusive inventory. These three anchors are
   * part of the signed contract authority, not merely writer suggestions. */
  authoringAnchors?: ExclusiveVisualAuthoringAnchor[];
  /** Explicit authority marker for current production inventory. Historical
   * golden-v1 contracts remain readable, but cannot silently acquire the new
   * twelve-turn plan merely because they happen to contain twelve lines. */
  authoringPlanVersion?: ExclusiveVisualAuthoringPlanVersion;
};

export type ExclusiveVisualContractAuthority = {
  version: "exclusive-contract-authority-v1";
  contract: ExclusiveVisualContract;
  digest: string;
};

export type ExclusiveVisualPalette = {
  companyId: string;
  referenceId: string;
  approved: boolean;
  errors: string[];
  slots: Partial<Record<DapitalLibrarySlot, DapitalLibraryCandidateSummary[]>>;
  authoringAnchors: ExclusiveVisualAuthoringAnchor[];
};

export type ExclusiveVisualAuthoringAnchor = {
  slot: "hook_graphic" | "concept_visual";
  clipId: string;
  scene: string;
  matchTerms: string[];
};

type CandidateLoader = typeof listDapitalLibraryCandidatesForSlot;

const LEADING_REACTION = /^(?:bro|wait|nah|seriously|exactly|wild|cooked|panic|freeze|blank|sweat|no way|okay|fine|fair|bet|huh|that was useful)\b/i;
const EXPLICIT_REACTION_QUESTION = /^(?:what|how|why|who|where|when)\b[^?]*\?\s*$/i;
/** Writer-facing examples are kept beside the authoritative matcher. Keep
 * this list narrow: an ordinary abstract word must never authorize paid image
 * generation by itself. */
export const EXCLUSIVE_AI_CONCEPT_VISUAL_PROMPT_TERMS = [
  "phone", "screen", "laptop", "desk", "room", "call", "meeting", "interview",
  "camera", "headphones", "post", "headline", "link", "screenshot", "chart",
  "feed", "timeline", "group chat", "message", "note", "tab", "door", "wall",
  "map", "office", "calendar", "microphone", "keyboard",
  "window", "notebook", "paper", "page", "paragraph", "printout", "chair",
  "scroll", "read/reading", "typing/typed", "stare", "pause", "sweat", "freeze",
  "click", "walk", "sit",
].join(", ");

const CONCRETE_VISUAL = /\b(?:phones?|screens?|laptops?|desks?|rooms?|calls?|meetings?|interviews?|cameras?|headphones?|posts?|headlines?|links?|screenshots?|charts?|feeds?|timelines?|group chats?|messages?|notes?|tabs?|doors?|walls?|maps?|offices?|calendars?|microphones?|keyboards?|windows?|notebooks?|papers?|pages?|paragraphs?|printouts?|chairs?|scroll(?:s|ed|ing)?|read(?:s|ing)?|typ(?:ed|ing)|star(?:e|es|ed|ing)|paus(?:e|es|ed|ing)|sweat(?:s|ed|ing)?|freez(?:e|es|ing)|froze|click(?:s|ed|ing)?|walk(?:s|ed|ing)?|sit(?:s|ting)?|sat)\b/i;
const ABSTRACT_VISUAL_IDIOMS = [
  /\broom for (?:doubt|improvement|debate|error)\b/gi,
  /\bon the same page\b/gi,
  /\b(?:idea|concept|lesson|answer|reason)\s+click(?:ed|s)?\b/gi,
  /\bwalk me through (?:it|that|this)\b/gi,
  /\b(?:it|that|this)\s+(?:is|was)\s+(?:your|my|his|her|their|our)\s+call\b/gi,
] as const;

export function exclusiveVisualTextAllowsAiConcept(text: string): boolean {
  const withoutAbstractIdioms = ABSTRACT_VISUAL_IDIOMS.reduce(
    (value, pattern) => value.replace(pattern, " "),
    text,
  );
  return CONCRETE_VISUAL.test(withoutAbstractIdioms);
}
const MAX_CONTROLLED_VISUAL_CONTINUATION_WORDS = 8;
const REQUIRED_AUTHORING_HOOK_ANCHORS = 1;
const REQUIRED_AUTHORING_CONCEPT_ANCHORS = 2;
const REQUIRED_AUTHORING_GALLERY_ANCHORS =
  REQUIRED_AUTHORING_HOOK_ANCHORS + REQUIRED_AUTHORING_CONCEPT_ANCHORS;
const CURRENT_AUTHORING_LINE_COUNT = 12;
const CURRENT_AUTHORING_PRODUCT_LINE = 9;
const CURRENT_AUTHORING_CTA_LINE = 12;

const AUTHORING_BOILERPLATE_TERMS = new Set([
  "approved",
  "advertising",
  "asset",
  "broad",
  "brand",
  "clip",
  "context",
  "content",
  "cutaway",
  "cutaways",
  "intake",
  "external",
  "footage",
  "generic",
  "image",
  "manifest",
  "metadata",
  "official",
  "observed",
  "pexels",
  "production",
  "real",
  "scene",
  "source",
  "stock",
  "useful",
  "video",
  "visible",
  "visual",
  "watermark",
]);

const UNSAFE_AUTHORING_TERMS_BY_COMPANY: Record<string, RegExp> = {
  dapital: /\b(?:bitcoin|cash|coinbase|crash(?:ed|es|ing)?|crypto(?:currency)?|dump(?:ed|s|ing)?|ethereum|money|nasdaq|nyse|profit(?:able|ed|ing|s)?|pump(?:ed|s|ing)?|robinhood|solana|wall[ _-]?street)\b|new york stock exchange/i,
  cluely: /\b(?:bypass(?:ed|es|ing)?|cheat(?:ed|s|ing)?|exact[ _-]?answers?|hidden|invisible|listen(?:ed|s|ing)?|record(?:ed|s|ing)?|screen[ _-]?shares?|secret(?:ly)?)\b/i,
};

const UNSAFE_OFFICIAL_CAPABILITY_BY_COMPANY: Record<string, RegExp> = {
  dapital: UNSAFE_AUTHORING_TERMS_BY_COMPANY.dapital,
  // The approved source-free truth is live-context organization while the
  // person composes their own response. Old ads, exact-answer cards, and
  // capture/stealth UI are official media, but they are not approved proof of
  // that narrow capability and must never win product/CTA selection.
  cluely: /\b(?:answers?|bypass(?:ed|es|ing)?|cheat(?:ed|es|ing)?|exam|exact[ _-]?answers?|hidden|invisible|listen(?:ed|s|ing)?|quiz|record(?:ed|s|ing)?|screen[ _-]?shares?|secret(?:ly)?|stealth|undetectable)\b/i,
};

function normalizedBody(text: string): string {
  return text.replace(/^(?:Peter|Stewie):\s*/i, "").replace(/\s+/g, " ").trim();
}

function isReactionLine(text: string): boolean {
  const body = normalizedBody(text);
  // Once the line introduces a concrete object/action it needs a semantic
  // scene, even if it starts with "Wait" or is phrased as a question. Reserve
  // reaction_meme for short connective emotion that can safely continue on
  // gameplay; the current production libraries intentionally have no generic
  // reaction filler pool.
  return !exclusiveVisualTextAllowsAiConcept(body) &&
    (LEADING_REACTION.test(body) || EXPLICIT_REACTION_QUESTION.test(body));
}

function isControlledVisualContinuation(params: {
  text: string;
  index: number;
  expectation: ExclusiveVisualExpectation;
  slot: DapitalLibrarySlot;
}): boolean {
  if (
    params.index === 0 ||
    params.expectation !== "semantic" ||
    params.slot !== "reaction_meme" ||
    !isReactionLine(params.text) ||
    exclusiveVisualTextAllowsAiConcept(params.text)
  ) {
    return false;
  }
  const words = normalizedBody(params.text).match(/[A-Za-z0-9']+/g) ?? [];
  return words.length > 0 && words.length <= MAX_CONTROLLED_VISUAL_CONTINUATION_WORDS;
}

export function classifyExclusiveVisualExpectation(params: {
  companyId: string;
  text: string;
  approvedCtaTokens?: readonly string[];
}): ExclusiveVisualExpectation {
  return classifyEvidenceExpectation(
    normalizedBody(params.text),
    params.companyId,
    params.approvedCtaTokens ?? [],
  );
}

function slotForLine(params: {
  companyId: string;
  text: string;
  speaker: string;
  index: number;
  expectation: ExclusiveVisualExpectation;
}): DapitalLibrarySlot {
  if (params.expectation === "cta") return "cta_card";
  if (params.expectation === "official_product") return "product_bridge";
  if (params.expectation === "literal_source") return "proof_source";
  if (params.index === 0) return "hook_graphic";
  if (isReactionLine(params.text)) return "reaction_meme";
  return "concept_visual";
}

function plannedSegment(params: {
  lineNumber: number;
  speaker: string;
  text: string;
  slot: DapitalLibrarySlot;
}): PlannedSegment {
  return {
    id: `exclusive-contract-${params.lineNumber}`,
    lineNumber: params.lineNumber,
    rawLine: `${params.speaker}: ${params.text}`,
    text: params.text,
    scriptMode: "soft_ad_short",
    speaker: params.speaker,
    speakerSource: "manual",
    manualBroll: null,
    highlightPhrases: [],
    highlightSource: "none",
    brollPlan: {
      decisionSource: "director",
      sopSlotType: params.slot,
      visualType:
        params.slot === "reaction_meme" ? "reaction_meme" :
        params.slot === "proof_source" ? "proof" :
        params.slot === "product_bridge" ? "company_visual" :
        params.slot === "cta_card" ? "playbook_visual" :
        params.slot === "hook_graphic" ? "source_receipt" :
        "data_visual",
      searchQuery: params.text,
      reactionQuery: params.slot === "reaction_meme" ? params.text : "",
      generationPrompt: "",
      anchorPhrase: null,
      confidence: 1,
      visualReason: `Prepaid-cost visual contract for ${params.slot}.`,
      reuseReason: "none",
    },
  };
}

function isOfficialCandidate(candidate: DapitalLibraryCandidateSummary): boolean {
  if (candidate.rightsStatus === "official_brand_content") {
    return true;
  }
  if (candidate.rightsStatus !== "user_supplied_approved") {
    // Stock footage may illustrate a generic screen, but it can never prove
    // the real product UI or serve as an official CTA merely because loose
    // metadata contains "product_ui" or "screen_recording".
    return false;
  }
  return /^official(?:_|$)/i.test(candidate.group ?? "") ||
    candidate.assetIntents.some((intent) => /official_brand|official_product|brand_asset/i.test(intent));
}

function isLiteralProofCandidate(candidate: DapitalLibraryCandidateSummary): boolean {
  return isOfficialCandidate(candidate) || candidate.assetIntents.some((intent) =>
    /source_screenshot|source_video|public_web_screenshot|data_screenshot|screen_recording|official_page/i.test(intent),
  );
}

function approvedCandidates(
  candidates: readonly DapitalLibraryCandidateSummary[],
  expectation: ExclusiveVisualExpectation,
  spokenText: string,
  slot: DapitalLibrarySlot,
  requireSemanticMatch = true,
  companyId = "",
): DapitalLibraryCandidateSummary[] {
  const production = candidates.filter((candidate) =>
    candidate.allowedUse === "production" && candidate.qaStatus === "pass",
  );
  if (expectation === "official_product" || expectation === "cta") {
    return production.filter(isOfficialCandidate).filter((candidate) =>
      isSafeOfficialCandidate(companyId, candidate),
    );
  }
  if (expectation === "literal_source") {
    return production.filter(isLiteralProofCandidate);
  }
  if (!requireSemanticMatch) {
    return production.filter((candidate) => candidate.score >= 55);
  }
  return production.filter((candidate) => {
    const relevance = candidate.keywordOverlap === undefined
      ? dapitalCandidateSemanticRelevance(candidate, spokenText)
      : {
          keywordOverlap: candidate.keywordOverlap,
          keywordCoverage: candidate.keywordCoverage ?? 0,
          matchedKeywords: candidate.matchedKeywords ?? [],
        };
    // Slot/format/landscape points can put an unrelated clip above 55. A
    // substantive spoken-line keyword must match; reaction memes may instead
    // match an explicit reaction/emotion category derived from the line.
    const reactionMatch = slot === "reaction_meme" &&
      (candidate.reactionCategoryOverlap ?? 0) > 0;
    return candidate.score >= 55 && (relevance.keywordOverlap > 0 || reactionMatch);
  });
}

function uniqueCandidates(
  candidates: readonly DapitalLibraryCandidateSummary[],
): DapitalLibraryCandidateSummary[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const clipId = candidate.clipId.trim();
    if (!clipId || seen.has(clipId)) return false;
    seen.add(clipId);
    return true;
  });
}

function isNonPromotionalGalleryCandidate(candidate: DapitalLibraryCandidateSummary): boolean {
  const roles = candidate.librarySlotTypes;
  return candidate.rightsStatus !== "official_brand_content" && roles.some((role) =>
    role === "hook_graphic" ||
    role === "proof_source" ||
    role === "concept_visual" ||
    role === "reaction_meme"
  ) && !roles.some((role) => role === "product_bridge" || role === "cta_card");
}

type RequiredAssetLine = {
  lineNumber: number;
  candidates: DapitalLibraryCandidateSummary[];
};

type SemanticCandidateStrength = {
  keywordOverlap: number;
  keywordCoverage: number;
  score: number;
};

function semanticCandidateStrength(
  candidate: DapitalLibraryCandidateSummary,
  spokenText: string,
): SemanticCandidateStrength {
  const relevance = candidate.keywordOverlap === undefined
    ? dapitalCandidateSemanticRelevance(candidate, spokenText)
    : {
        keywordOverlap: candidate.keywordOverlap,
        keywordCoverage: candidate.keywordCoverage ?? 0,
      };
  return {
    keywordOverlap: relevance.keywordOverlap,
    keywordCoverage: relevance.keywordCoverage,
    // The contract uses this only as a deterministic tie-breaker after
    // literal semantic overlap. Slot/format score can never rescue a weak
    // semantic match.
    score: candidate.score,
  };
}

function isStrongSemanticGalleryCandidate(
  candidate: DapitalLibraryCandidateSummary,
  spokenText: string,
): boolean {
  if (!isNonPromotionalGalleryCandidate(candidate)) return false;
  const relevance = semanticCandidateStrength(candidate, spokenText);
  return isStrongSemanticRelevance(relevance);
}

function isStrongSemanticRelevance(
  relevance: Pick<SemanticCandidateStrength, "keywordOverlap" | "keywordCoverage">,
): boolean {
  return (
    (relevance.keywordOverlap >= 1 && relevance.keywordCoverage >= 0.5) ||
    (relevance.keywordOverlap >= 2 && relevance.keywordCoverage >= 0.3) ||
    relevance.keywordOverlap >= 3
  );
}

function authoringCandidateDescriptor(
  candidate: DapitalLibraryCandidateSummary,
  includeClipId = false,
): string {
  return [
    includeClipId ? candidate.clipId : "",
    candidate.summary ?? "",
    candidate.group ?? "",
    candidate.semanticTags.join(" "),
    candidate.assetIntents.join(" "),
    candidate.memeCategories.join(" "),
    candidate.hookUseCases.join(" "),
  ].filter(Boolean).join(" ");
}

function normalizedCandidateSafetyText(
  candidate: DapitalLibraryCandidateSummary,
  includeClipId = true,
): string {
  return authoringCandidateDescriptor(candidate, includeClipId)
    .replace(/[_-]+/g, " ")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim();
}

function isSafeOfficialCandidate(
  companyId: string,
  candidate: DapitalLibraryCandidateSummary,
): boolean {
  const unsafe = UNSAFE_OFFICIAL_CAPABILITY_BY_COMPANY[companyId];
  return !unsafe?.test(normalizedCandidateSafetyText(candidate));
}

function isSafeAuthoringCandidate(
  companyId: string,
  candidate: DapitalLibraryCandidateSummary,
): boolean {
  const unsafe = UNSAFE_AUTHORING_TERMS_BY_COMPANY[companyId];
  if (unsafe?.test(normalizedCandidateSafetyText(candidate))) return false;
  // Authoring anchors must remain source-free semantic scenes. A clip can be
  // perfectly licensed and visually useful yet carry a named place or other
  // metadata that the unchanged evidence classifier correctly treats as a
  // literal external claim. Do not invite the writer to copy that metadata
  // into dialogue and discover the conflict only after a paid response.
  return classifyExclusiveVisualExpectation({
    companyId,
    text: authoringCandidateDescriptor(candidate),
  }) === "semantic";
}

function safeAuthoringMatchTerms(
  companyId: string,
  candidate: DapitalLibraryCandidateSummary,
): string[] {
  if (!isNonPromotionalGalleryCandidate(candidate) || !isSafeAuthoringCandidate(companyId, candidate)) {
    return [];
  }
  // Derive the vocabulary through the exact same conservative tokenizer and
  // stemming path used by the contract matcher. This avoids publishing prompt
  // synonyms that look useful to a writer but cannot satisfy preflight.
  const metadataText = authoringCandidateDescriptor(candidate);
  const matchedMetadataTerms = dapitalCandidateSemanticRelevance(candidate, metadataText).matchedKeywords;
  const unsafe = UNSAFE_AUTHORING_TERMS_BY_COMPANY[companyId];
  const matchTerms = [...new Set(matchedMetadataTerms)]
    .filter((term) => !AUTHORING_BOILERPLATE_TERMS.has(term))
    .filter((term) => !unsafe?.test(term))
    .filter((term) => sourceFreeInventoryLexicalIssues(companyId, term).length === 0)
    .slice(0, 8);
  if (matchTerms.length < 3) return [];

  // Fail closed unless the exact terms exposed to the writer independently
  // satisfy today's strong-gallery threshold. The threshold itself remains in
  // one place: isStrongSemanticRelevance. Palette candidates cache relevance
  // against the angle query, so this canonical authoring check intentionally
  // recomputes relevance against the terms that will actually reach dialogue.
  const canonicalTerms = matchTerms.join(" ");
  if (sourceFreeInventoryLexicalIssues(companyId, canonicalTerms).length > 0) {
    return [];
  }
  if (classifyExclusiveVisualExpectation({ companyId, text: canonicalTerms }) !== "semantic") {
    return [];
  }
  const canonicalRelevance = dapitalCandidateSemanticRelevance(candidate, canonicalTerms);
  return isStrongSemanticRelevance(canonicalRelevance) ? matchTerms : [];
}

function authoringScene(
  companyId: string,
  candidate: DapitalLibraryCandidateSummary,
  matchTerms: readonly string[],
): string {
  const summary = (candidate.summary ?? "")
    .replace(/^pexels stock footage for\s*["']?/i, "")
    .replace(/^["']|["']$/g, "")
    // Rights/QA and retrieval metadata are not scene direction. Letting the
    // writer copy phrases such as "real time", "no watermark observed", or
    // "no visible app advertising" produced stiff dialogue and occasionally
    // crossed the unchanged source-free claims gate.
    .replace(/^real\s+/i, "")
    .replace(/\breal[ -]?time\b/gi, "")
    .replace(/\bstock price movement\b/gi, "stock chart")
    .replace(/\bexternal\b/gi, "")
    .replace(/,?\s*no visible app advertising\b/gi, "")
    .replace(/,?\s*no watermark observed\b/gi, "")
    .replace(/,?\s*useful for broad market-context cutaways\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.])/g, "$1")
    .replace(/^[,\s]+|[,\s]+$/g, "")
    .trim();
  const normalizedSummary = ` ${summary.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const normalizedClipId = candidate.clipId.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return summary &&
    normalizedClipId &&
    !normalizedSummary.includes(` ${normalizedClipId} `) &&
    sourceFreeInventoryLexicalIssues(companyId, summary).length === 0
    ? summary
    : matchTerms.join(" ");
}

function authoringAnchorSemanticSignature(anchor: ExclusiveVisualAuthoringAnchor): string {
  const scene = anchor.scene.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const terms = [...new Set(anchor.matchTerms.map((term) => term.toLowerCase()))]
    .sort()
    .join(" ");
  return `${scene}|${terms}`;
}

function buildAuthoringAnchors(
  companyId: string,
  slots: Partial<Record<DapitalLibrarySlot, DapitalLibraryCandidateSummary[]>>,
): ExclusiveVisualAuthoringAnchor[] {
  const anchorFor = (
    slot: ExclusiveVisualAuthoringAnchor["slot"],
    candidate: DapitalLibraryCandidateSummary,
  ): ExclusiveVisualAuthoringAnchor | null => {
    const matchTerms = safeAuthoringMatchTerms(companyId, candidate);
    if (matchTerms.length < 3) return null;
    return {
      slot,
      clipId: candidate.clipId,
      scene: authoringScene(companyId, candidate, matchTerms),
      matchTerms,
    };
  };
  const ranked = (slot: ExclusiveVisualAuthoringAnchor["slot"]) =>
    [...(slots[slot] ?? [])]
      .sort((left, right) => right.score - left.score || left.clipId.localeCompare(right.clipId))
      .flatMap((candidate) => {
        const anchor = anchorFor(slot, candidate);
        return anchor ? [anchor] : [];
      });

  const hook = ranked("hook_graphic")[0];
  if (!hook) return [];
  const usedClipIds = new Set([hook.clipId]);
  const usedSemanticSignatures = new Set([authoringAnchorSemanticSignature(hook)]);
  const concepts: ExclusiveVisualAuthoringAnchor[] = [];
  for (const anchor of ranked("concept_visual")) {
    const semanticSignature = authoringAnchorSemanticSignature(anchor);
    if (usedClipIds.has(anchor.clipId) || usedSemanticSignatures.has(semanticSignature)) continue;
    usedClipIds.add(anchor.clipId);
    usedSemanticSignatures.add(semanticSignature);
    concepts.push(anchor);
    if (concepts.length === REQUIRED_AUTHORING_CONCEPT_ANCHORS) break;
  }
  return [hook, ...concepts];
}

function compareSemanticGalleryCandidates(
  spokenText: string,
  left: DapitalLibraryCandidateSummary,
  right: DapitalLibraryCandidateSummary,
): number {
  const leftStrength = semanticCandidateStrength(left, spokenText);
  const rightStrength = semanticCandidateStrength(right, spokenText);
  return rightStrength.keywordCoverage - leftStrength.keywordCoverage ||
    rightStrength.keywordOverlap - leftStrength.keywordOverlap ||
    rightStrength.score - leftStrength.score ||
    left.clipId.localeCompare(right.clipId);
}

function minimumAiConceptCount(lineCount: number): number {
  // Golden scripts are 10–12 turns and should normally contain multiple
  // bespoke concept stills. Short fixtures/legacy scripts retain a one-still
  // floor; semantic eligibility and gallery alternation set the natural cap.
  return lineCount >= 10 ? 2 : 1;
}

function combinations<T>(values: readonly T[], size: number): T[][] {
  if (size === 0) return [[]];
  if (values.length < size) return [];
  const output: T[][] = [];
  const visit = (start: number, selected: T[]) => {
    if (selected.length === size) {
      output.push([...selected]);
      return;
    }
    const remaining = size - selected.length;
    for (let index = start; index <= values.length - remaining; index += 1) {
      selected.push(values[index]);
      visit(index + 1, selected);
      selected.pop();
    }
  };
  visit(0, []);
  return output;
}

/** Deterministic maximum bipartite matching. A greedy "first clip per line"
 * can strand CTA/product lines that have only one eligible official asset;
 * the augmenting path keeps every primary assignment globally unique. */
function allocateUniquePrimaryAssets(
  requiredLines: readonly RequiredAssetLine[],
): Map<number, DapitalLibraryCandidateSummary> | null {
  const candidatesByLine = new Map(
    requiredLines.map((item) => [item.lineNumber, uniqueCandidates(item.candidates)] as const),
  );
  const assetOwner = new Map<string, number>();
  const assignedByLine = new Map<number, DapitalLibraryCandidateSummary>();
  const augment = (lineNumber: number, visitedAssetIds: Set<string>): boolean => {
    for (const candidate of candidatesByLine.get(lineNumber) ?? []) {
      if (visitedAssetIds.has(candidate.clipId)) continue;
      visitedAssetIds.add(candidate.clipId);
      const previousOwner = assetOwner.get(candidate.clipId);
      if (previousOwner === undefined || augment(previousOwner, visitedAssetIds)) {
        assetOwner.set(candidate.clipId, lineNumber);
        assignedByLine.set(lineNumber, candidate);
        return true;
      }
    }
    return false;
  };
  const constrainedFirst = [...requiredLines].sort((left, right) =>
    (candidatesByLine.get(left.lineNumber)?.length ?? 0) -
      (candidatesByLine.get(right.lineNumber)?.length ?? 0) ||
    left.lineNumber - right.lineNumber,
  );
  for (const item of constrainedFirst) {
    if (!augment(item.lineNumber, new Set())) return null;
  }
  return assignedByLine.size === requiredLines.length ? assignedByLine : null;
}

export function exclusiveContractLineAllowsAiFallback(
  line: ExclusiveVisualContractLine | undefined,
): boolean {
  return Boolean(
    line &&
    line.assetIds.length === 0 &&
    line.expectation === "semantic" &&
    line.slot === "concept_visual" &&
    line.allowAiConcept,
  );
}

export function exclusiveContractLineContinuesPreviousVisual(
  line: ExclusiveVisualContractLine | undefined,
): boolean {
  return Boolean(
    line?.continuePreviousVisual === true &&
    line.assetIds.length === 0 &&
    line.expectation === "semantic" &&
    line.slot === "reaction_meme" &&
    !line.allowAiConcept,
  );
}

export async function buildExclusiveVisualPalette(params: {
  companyId: string;
  referenceId: string;
  angle: string;
  teachingPoint: string;
  feature: string;
  candidateLoader?: CandidateLoader;
}): Promise<ExclusiveVisualPalette> {
  const loader = params.candidateLoader ?? listDapitalLibraryCandidatesForSlot;
  const slots: DapitalLibrarySlot[] = [
    "hook_graphic",
    "concept_visual",
    "reaction_meme",
    "product_bridge",
    "cta_card",
  ];
  const query = `${params.angle}. ${params.teachingPoint}. ${params.feature}.`;
  const entries = await Promise.all(slots.map(async (slot) => {
    const candidates = await loader({
      companyId: params.companyId as BrandLibraryCompanyId,
      slot,
      limit: 200,
      segment: plannedSegment({ lineNumber: 1, speaker: "Stewie", text: query, slot }),
    }).catch(() => []);
    const expectation: ExclusiveVisualExpectation =
      slot === "product_bridge" ? "official_product" : slot === "cta_card" ? "cta" : "semantic";
    // A palette is an inventory offered to the writer, not a claim that the
    // current angle already matches a specific clip. Per-line contracts apply
    // the strict semantic match after the writer has produced actual prose.
    return [slot, approvedCandidates(candidates, expectation, query, slot, false, params.companyId)] as const;
  }));
  const bySlot = Object.fromEntries(entries) as Partial<Record<DapitalLibrarySlot, DapitalLibraryCandidateSummary[]>>;
  const errors: string[] = [];
  for (const slot of ["product_bridge", "cta_card"] as const) {
    if ((bySlot[slot] ?? []).length === 0) errors.push(`No approved ${slot} asset is available for ${params.referenceId}.`);
  }
  const hasContentGallery = (["hook_graphic", "concept_visual", "reaction_meme"] as const)
    .some((slot) => (bySlot[slot] ?? []).some(isNonPromotionalGalleryCandidate));
  if (!hasContentGallery) {
    errors.push(`No approved non-promotional gallery asset is available for ${params.referenceId}.`);
  }
  const authoringAnchors = buildAuthoringAnchors(params.companyId, bySlot);
  const hookAnchorCount = authoringAnchors.filter((anchor) => anchor.slot === "hook_graphic").length;
  const conceptAnchorCount = authoringAnchors.filter((anchor) => anchor.slot === "concept_visual").length;
  if (hookAnchorCount < REQUIRED_AUTHORING_HOOK_ANCHORS) {
    errors.push(`No safe strongly authorable hook_graphic anchor is available for ${params.referenceId}.`);
  }
  if (conceptAnchorCount < REQUIRED_AUTHORING_CONCEPT_ANCHORS) {
    errors.push(
      `Fewer than ${REQUIRED_AUTHORING_CONCEPT_ANCHORS} distinct safe strongly authorable concept_visual anchors are available for ${params.referenceId}.`,
    );
  }
  return {
    companyId: params.companyId,
    referenceId: params.referenceId,
    approved: errors.length === 0,
    errors,
    slots: bySlot,
    authoringAnchors,
  };
}

function normalizedPlannerTokenSequence(value: string): string {
  return (value.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(" ");
}

function textContainsPlannerIdentifier(text: string, identifier: string): boolean {
  const haystack = normalizedPlannerTokenSequence(text);
  const needle = normalizedPlannerTokenSequence(identifier);
  return Boolean(needle) && ` ${haystack} `.includes(` ${needle} `);
}

function paletteClipIds(palette: ExclusiveVisualPalette): string[] {
  return [...new Set([
    ...palette.authoringAnchors.map((anchor) => anchor.clipId),
    ...Object.values(palette.slots).flatMap((candidates) =>
      (candidates ?? []).map((candidate) => candidate.clipId),
    ),
  ].map((clipId) => clipId.trim()).filter(Boolean))];
}

function writerSafeCandidateProjection(
  companyId: string,
  candidate: DapitalLibraryCandidateSummary,
): { scene: string; matchTerms: string[] } | null {
  const matchTerms = safeAuthoringMatchTerms(companyId, candidate);
  if (matchTerms.length < 3) return null;
  return {
    scene: authoringScene(companyId, candidate, matchTerms),
    matchTerms,
  };
}

export function exclusiveVisualWriterOutputErrors(
  palette: ExclusiveVisualPalette,
  output: { angle: string; script: string },
): string[] {
  const identifiers = paletteClipIds(palette);
  const internalLabel = /\b(?:planner[ _-]?asset|hook[ _-]?anchor|concept[ _-]?anchor(?:[ _-]?\d+)?)\b/i;
  const leaks = (text: string) =>
    internalLabel.test(text) || identifiers.some((identifier) =>
      textContainsPlannerIdentifier(text, identifier),
    );
  return [
    ...(leaks(output.angle) ? ["angle exposes internal visual planner metadata"] : []),
    ...(leaks(output.script) ? ["dialogue exposes internal visual planner metadata"] : []),
  ];
}

export function exclusiveVisualPalettePrompt(palette: ExclusiveVisualPalette): string {
  const lines = Object.entries(palette.slots).flatMap(([slot, candidates]) => {
    const writerSafeCandidates = (candidates ?? []).flatMap<{
      projection: ReturnType<typeof writerSafeCandidateProjection>;
    }>((candidate) => {
      if (slot === "product_bridge" || slot === "cta_card") {
        return isOfficialCandidate(candidate) && isSafeOfficialCandidate(palette.companyId, candidate)
          ? [{ projection: null }]
          : [];
      }
      const projection = writerSafeCandidateProjection(palette.companyId, candidate);
      return projection ? [{ projection }] : [];
    });
    const projectionSignature = (projection: NonNullable<ReturnType<typeof writerSafeCandidateProjection>>): string => {
      const scene = projection.scene.trim().toLowerCase().replace(/\s+/g, " ");
      const terms = [...new Set(projection.matchTerms.map((term) => term.trim().toLowerCase()))]
        .filter(Boolean)
        .sort()
        .join("|");
      return `${scene}|${terms}`;
    };
    const distinctWriterOptions = writerSafeCandidates.filter(({ projection }, index, rows) => {
      if (!projection) return index === 0;
      const signature = projectionSignature(projection);
      return rows.findIndex((row) => row.projection &&
        projectionSignature(row.projection) === signature
      ) === index;
    });
    return distinctWriterOptions.slice(0, 4).map(({ projection }, index) => {
      if (slot === "product_bridge") {
        return `${slot} option ${index + 1}: capability=approved_official_product_ui`;
      }
      if (slot === "cta_card") {
        return `${slot} option ${index + 1}: capability=approved_official_brand_cta`;
      }
      return `${slot} option ${index + 1}: scene=${projection!.scene}; tags=${projection!.matchTerms.join(", ")}`;
    });
  });
  const hookAnchor = palette.authoringAnchors.find((anchor) => anchor.slot === "hook_graphic");
  const conceptAnchors = palette.authoringAnchors.filter((anchor) => anchor.slot === "concept_visual");
  const mandatoryWords = (anchor: ExclusiveVisualAuthoringAnchor): string =>
    anchor.matchTerms.slice(0, 3).join(", ");
  const requiredAnchorLines = [
    ...(hookAnchor
      ? [`REQUIRED HOOK GALLERY ANCHOR (LINE 1; hook-only, never AI): label=HOOK_ANCHOR; scene=${hookAnchor.scene}; mandatory_exact_words=${mandatoryWords(hookAnchor)}; additional_match_terms=${hookAnchor.matchTerms.slice(3).join(", ") || "none"}`]
      : []),
    ...conceptAnchors.map((anchor, index) =>
      `REQUIRED LATER GALLERY ANCHOR ${index + 1} (use on its own later semantic turn): label=CONCEPT_ANCHOR_${index + 1}; scene=${anchor.scene}; mandatory_exact_words=${mandatoryWords(anchor)}; additional_match_terms=${anchor.matchTerms.slice(3).join(", ") || "none"}`
    ),
  ];
  const prompt = [
    `VISUAL PALETTE FOR ${palette.referenceId}`,
    ...requiredAnchorLines,
    "Anchor labels are planning metadata only. NEVER write, say, paraphrase, or place an anchor label in dialogue or an angle title. For each required anchor, put all three mandatory_exact_words verbatim together on its one natural owner line; extra match terms are optional.",
    "AVAILABLE APPROVED VISUAL PALETTE — write scenes that these assets or a literal AI concept can actually show:",
    ...lines,
    "Product and CTA lines must fit the official product/brand assets above. Do not write a product capability that the palette cannot demonstrate.",
    "Every non-product line needs a concrete visual noun or action. AI concept art is allowed only for semantic scenes, never for factual proof or product UI.",
    "A short reaction or confirmation (for example Exactly, Fair, Bet, or a brief follow-up question) may intentionally return to character + captions + gameplay, but it must introduce no new fact, product claim, CTA, visual object, or action.",
  ].join("\n");
  if (paletteClipIds(palette).some((clipId) => textContainsPlannerIdentifier(prompt, clipId))) {
    throw new Error(`Visual palette prompt for ${palette.referenceId} contains a planner asset identifier.`);
  }
  return prompt;
}

export function exclusiveVisualWriterChecklist(
  palettes: readonly ExclusiveVisualPalette[],
): string {
  const references = [...new Set(palettes.map((palette) => palette.referenceId))];
  const minimumAiCount = minimumAiConceptCount(CURRENT_AUTHORING_LINE_COUNT);
  return [
    `HARD EXCLUSIVE VISUAL WRITER CHECKLIST FOR ${references.join(", ") || "EACH ASSIGNED REFERENCE"}:`,
    "Use only the VISUAL PALETTE carrying the same Gxx reference as the script.",
    "Line 1 is always hook_graphic-only and can never use AI; make line 1 strongly match that reference's REQUIRED HOOK GALLERY ANCHOR.",
    `Use all ${REQUIRED_AUTHORING_GALLERY_ANCHORS} required anchors on ${REQUIRED_AUTHORING_GALLERY_ANCHORS} separate strong semantic gallery turns: one hook plus ${REQUIRED_AUTHORING_CONCEPT_ANCHORS} later gallery turns.`,
    "For each required anchor, copy all three mandatory_exact_words verbatim into its one owner turn. The two later owner turns remain dynamic and must be different from each other.",
    `Include at least ${minimumAiCount} concrete semantic concept turns eligible for tailored AI stills. This is a safety floor, never a target or ceiling: add as many further AI-eligible scenes as the dialogue genuinely needs (commonly 3-5 or more) while preserving the gallery-separation rule.`,
    "If an angle's creative object is absent from its same-Gxx palette, use that object only on an AI-eligible concept turn, include a concrete noun or action recognized by the current AI eligibility rule, and never place it on line 1.",
    "Between every two AI concept turns, place a strongly matched semantic gallery turn. A reaction continuation, official product turn, or CTA does not count as the separating gallery turn.",
    `Every semantic non-product turn must choose exactly one visual mode: (1) a strong gallery turn using its required anchor match terms, (2) a concrete concept turn for AI, or (3) a standalone ${MAX_CONTROLLED_VISUAL_CONTINUATION_WORDS}-words-or-fewer reaction that adds no fact, product claim, CTA, visual object, or action and intentionally continues the previous visual.`,
    `Before returning JSON, privately label every turn G, A, C, PRODUCT, or CTA, then remove the labels. G must contain at least three exact tags from one listed gallery option; A must contain an exact noun or action from the AI eligibility list; C must satisfy the ${MAX_CONTROLLED_VISUAL_CONTINUATION_WORDS}-word continuation rule. Rewrite every unlabeled turn, and keep a G turn between every pair of A turns.`,
    "Use gallery anchor terms only to describe a present physical person, object, screen, or action. Never turn an anchor into a claim about what a post, screenshot, translation, chart, pattern, or source actually said, omitted, proved, predicted, or did.",
    "Never authorize AI for proof, official product, or CTA turns, and never put visual palette labels or planner metadata in spoken dialogue.",
  ].join(" ");
}

function authoringAnchorLineRelevance(
  anchor: ExclusiveVisualAuthoringAnchor,
  spokenText: string,
): DapitalCandidateSemanticRelevance {
  return dapitalCandidateSemanticRelevance({
    summary: anchor.matchTerms.join(" "),
    group: "",
    semanticTags: anchor.matchTerms,
    assetIntents: [],
    memeCategories: [],
    hookUseCases: [],
  }, spokenText);
}

function lineStronglyUsesAuthoringAnchor(
  anchor: ExclusiveVisualAuthoringAnchor,
  spokenText: string,
): boolean {
  const relevance = authoringAnchorLineRelevance(anchor, spokenText);
  return relevance.keywordOverlap >= 3 && isStrongSemanticRelevance(relevance);
}

function authoringAnchorDefinitionErrors(
  anchors: readonly ExclusiveVisualAuthoringAnchor[],
  companyId?: string,
): string[] {
  const errors: string[] = [];
  const hookCount = anchors.filter((anchor) => anchor.slot === "hook_graphic").length;
  const conceptCount = anchors.filter((anchor) => anchor.slot === "concept_visual").length;
  if (anchors.length !== REQUIRED_AUTHORING_GALLERY_ANCHORS ||
      hookCount !== REQUIRED_AUTHORING_HOOK_ANCHORS ||
      conceptCount !== REQUIRED_AUTHORING_CONCEPT_ANCHORS) {
    errors.push("Exclusive visual authoring authority must contain exactly one hook and two concept anchors.");
  }
  if (new Set(anchors.map((anchor) => anchor.clipId.trim())).size !== anchors.length) {
    errors.push("Exclusive visual authoring anchor clip ids must be globally unique.");
  }
  if (new Set(anchors.map(authoringAnchorSemanticSignature)).size !== anchors.length) {
    errors.push("Exclusive visual authoring anchors must have distinct authorable semantic signatures.");
  }
  for (const [index, anchor] of anchors.entries()) {
    const terms = [...new Set(anchor.matchTerms.map((term) => term.trim().toLowerCase()).filter(Boolean))];
    if (!anchor.clipId.trim() || !anchor.scene.trim() || terms.length < 3) {
      errors.push(`Exclusive visual authoring anchor ${index + 1} is incomplete.`);
    }
    if (companyId) {
      const unsafe = UNSAFE_AUTHORING_TERMS_BY_COMPANY[companyId];
      const authoringText = `${anchor.scene} ${terms.join(" ")}`
        .replace(/[_-]+/g, " ")
        .replace(/[^A-Za-z0-9]+/g, " ");
      if (unsafe?.test(authoringText) ||
          sourceFreeInventoryLexicalIssues(companyId, authoringText).length > 0 ||
          classifyExclusiveVisualExpectation({ companyId, text: anchor.scene }) !== "semantic" ||
          classifyExclusiveVisualExpectation({ companyId, text: terms.join(" ") }) !== "semantic") {
        errors.push(`Exclusive visual authoring anchor ${index + 1} is not source-free semantic authority.`);
      }
    }
  }
  return errors;
}

export async function buildExclusiveVisualContract(params: {
  companyId: string;
  referenceId: string;
  script: string;
  approvedCtaTokens?: readonly string[];
  sourceReceiptIds?: readonly string[];
  authoringAnchors?: readonly ExclusiveVisualAuthoringAnchor[];
  authoringReferenceId?: string;
  authoringPlanVersion?: ExclusiveVisualAuthoringPlanVersion;
  candidateLoader?: CandidateLoader;
}): Promise<ExclusiveVisualContract> {
  const loader = params.candidateLoader ?? listDapitalLibraryCandidatesForSlot;
  const parsed = parseScript(params.script);
  const errors: string[] = [];
  const sourceReceipts = [...new Set((params.sourceReceiptIds ?? []).filter(Boolean))];
  const lines: ExclusiveVisualContractLine[] = [];
  const approvedByLine = new Map<number, DapitalLibraryCandidateSummary[]>();
  const strongGalleryByLine = new Map<number, DapitalLibraryCandidateSummary[]>();
  for (const [index, segment] of parsed.entries()) {
    const expectation = classifyExclusiveVisualExpectation({
      companyId: params.companyId,
      text: segment.text,
      approvedCtaTokens: params.approvedCtaTokens,
    });
    const slot = slotForLine({
      companyId: params.companyId,
      text: segment.text,
      speaker: segment.manualSpeaker ?? "peter",
      index,
      expectation,
    });
    const continuePreviousVisual = isControlledVisualContinuation({
      text: segment.text,
      index,
      expectation,
      slot,
    });
    const candidates = continuePreviousVisual
      ? []
      : await loader({
          companyId: params.companyId as BrandLibraryCompanyId,
          slot,
          limit: 200,
          segment: plannedSegment({
            lineNumber: segment.lineNumber,
            speaker: segment.manualSpeaker ?? "peter",
            text: segment.text,
            slot,
          }),
        }).catch(() => []);
    const approved = uniqueCandidates(
      approvedCandidates(candidates, expectation, segment.text, slot, true, params.companyId),
    );
    approvedByLine.set(segment.lineNumber, approved);
    const strongGallery = approved
      .filter((candidate) => isStrongSemanticGalleryCandidate(candidate, segment.text))
      .sort((left, right) => compareSemanticGalleryCandidates(segment.text, left, right));
    strongGalleryByLine.set(segment.lineNumber, strongGallery);
    const allowAiConcept = !continuePreviousVisual && expectation === "semantic" &&
      slot === "concept_visual" &&
      exclusiveVisualTextAllowsAiConcept(segment.text);
    const sourceReceiptId = expectation === "literal_source" ? sourceReceipts[0] : undefined;
    if (expectation === "literal_source" && !sourceReceiptId) {
      errors.push(`Line ${segment.lineNumber} makes a literal external claim without a trusted source receipt.`);
    }
    if ((expectation === "official_product" || expectation === "cta") && approved.length === 0) {
      errors.push(`Line ${segment.lineNumber} has no approved official ${slot} asset.`);
    }
    if (expectation === "literal_source" && approved.length === 0) {
      errors.push(`Line ${segment.lineNumber} has no real proof asset for its literal claim.`);
    }
    // Allocation requires a strong semantic gallery match. A merely approved
    // weak-overlap candidate cannot rescue a non-AI semantic line, so report
    // that deterministic blocker directly instead of hiding it behind the
    // aggregate mix error below.
    if (expectation === "semantic" && strongGallery.length === 0 &&
        !allowAiConcept && !continuePreviousVisual) {
      errors.push(`Line ${segment.lineNumber} has no semantically matching approved asset and is not eligible for an AI concept still.`);
    }
    lines.push({
      lineNumber: segment.lineNumber,
      spokenText: segment.text,
      expectation,
      slot,
      visualIntent: `${slot}: ${segment.text}`,
      approvedFactId: expectation === "official_product"
        ? `${params.companyId}.approved_live_product_truth`
        : undefined,
      sourceReceiptId,
      // Assigned only after every line has been considered. Per-line slice(0)
      // lets the same multi-role clip leak into several rows; the renderer's
      // global used-url set then blanks later rows or triggers surprise AI.
      assetIds: [],
      allowAiConcept,
      continuePreviousVisual,
    });
  }
  const requiredAuthoringAnchors = params.authoringAnchors?.map((anchor) => ({
    slot: anchor.slot,
    clipId: anchor.clipId,
    scene: anchor.scene,
    matchTerms: [...anchor.matchTerms],
  }));
  const usesCurrentAuthoringPlan =
    params.authoringPlanVersion === EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION;
  if (params.authoringPlanVersion !== undefined && !usesCurrentAuthoringPlan) {
    errors.push("Unsupported exclusive visual authoring plan version.");
  }
  if (usesCurrentAuthoringPlan) {
    if (!requiredAuthoringAnchors) {
      errors.push("Current exclusive visual authoring plan requires signed gallery anchors.");
    }
    if (lines.length !== CURRENT_AUTHORING_LINE_COUNT) {
      errors.push(
        `Current exclusive visual authoring plan requires exactly ${CURRENT_AUTHORING_LINE_COUNT} dialogue lines.`,
      );
    }
    const productLine = lines.find((line) => line.lineNumber === CURRENT_AUTHORING_PRODUCT_LINE);
    if (productLine?.expectation !== "official_product" || productLine.slot !== "product_bridge") {
      errors.push(
        `Current exclusive visual authoring plan requires the official product bridge on line ${CURRENT_AUTHORING_PRODUCT_LINE}.`,
      );
    }
    const ctaLine = lines.find((line) => line.lineNumber === CURRENT_AUTHORING_CTA_LINE);
    if (ctaLine?.expectation !== "cta" || ctaLine.slot !== "cta_card") {
      errors.push(
        `Current exclusive visual authoring plan requires the canonical CTA on line ${CURRENT_AUTHORING_CTA_LINE}.`,
      );
    }
  }
  const forcedPrimaryByLine = new Map<number, DapitalLibraryCandidateSummary>();
  if (requiredAuthoringAnchors) {
    if (params.authoringReferenceId !== params.referenceId) {
      errors.push("Exclusive visual authoring anchors do not match the contract reference.");
    }
    errors.push(...authoringAnchorDefinitionErrors(requiredAuthoringAnchors, params.companyId));
    const hook = requiredAuthoringAnchors.find((anchor) => anchor.slot === "hook_graphic");
    const hookLine = lines.find((line) => line.lineNumber === 1);
    const hookCandidate = hook && hookLine
      ? (strongGalleryByLine.get(hookLine.lineNumber) ?? [])
          .find((candidate) =>
            candidate.clipId === hook.clipId && isSafeAuthoringCandidate(params.companyId, candidate),
          )
      : undefined;
    if (!hook || !hookLine || hookLine.slot !== "hook_graphic" ||
        !lineStronglyUsesAuthoringAnchor(hook, hookLine.spokenText) || !hookCandidate) {
      errors.push("Line 1 does not strongly bind the required hook authoring anchor.");
    } else {
      forcedPrimaryByLine.set(hookLine.lineNumber, hookCandidate);
    }

    const conceptOptions = requiredAuthoringAnchors
      .filter((anchor) => anchor.slot === "concept_visual")
      .map((anchor, conceptAnchorIndex) => ({
        anchor,
        conceptAnchorIndex,
        options: lines.flatMap((line) => {
          if (line.slot !== "concept_visual" || line.expectation !== "semantic" ||
              !lineStronglyUsesAuthoringAnchor(anchor, line.spokenText)) {
            return [];
          }
          const candidate = (strongGalleryByLine.get(line.lineNumber) ?? [])
            .find((item) =>
              item.clipId === anchor.clipId && isSafeAuthoringCandidate(params.companyId, item),
            );
          return candidate ? [{ lineNumber: line.lineNumber, candidate }] : [];
        }),
      }))
      .sort((left, right) =>
        left.options.length - right.options.length ||
        left.conceptAnchorIndex - right.conceptAnchorIndex,
      );
    const usedConceptLines = new Set<number>();
    for (const { conceptAnchorIndex, options } of conceptOptions) {
      const selected = options.find((option) => !usedConceptLines.has(option.lineNumber));
      if (!selected) {
        errors.push(
          `Required concept authoring anchor ${conceptAnchorIndex + 1} is not strongly bound to its own distinct concept_visual line.`,
        );
        continue;
      }
      usedConceptLines.add(selected.lineNumber);
      forcedPrimaryByLine.set(selected.lineNumber, selected.candidate);
    }
  }
  // Build a dynamic mixed-source plan before TTS or image spend. A tailored
  // AI still is mandatory when no STRONGLY relevant non-promotional gallery
  // clip exists, and preferred when the best clip only partially describes a
  // concrete scene. Golden 10–12 turn scripts normally receive several AI
  // stills (often 3–4, with no artificial low ceiling);
  // they are never adjacent, proof/product/CTA are never eligible, and at
  // least two semantic content lines stay in the approved gallery.
  const aiCandidates = lines.filter((line) =>
    line.expectation === "semantic" &&
    line.slot === "concept_visual" &&
    line.allowAiConcept &&
    !forcedPrimaryByLine.has(line.lineNumber),
  );
  const minimumAiCount = minimumAiConceptCount(lines.length);
  // There is deliberately no low fixed AI quota. Alternation, semantic
  // eligibility, and the two-gallery floor create the natural ceiling (a
  // normal 10–12 turn script tends to land around 3–4 tailored stills).
  const maximumAiCount = aiCandidates.length;
  const mandatoryAiLineNumbers = new Set(
    aiCandidates
      .filter((line) => (strongGalleryByLine.get(line.lineNumber) ?? []).length === 0)
      .map((line) => line.lineNumber),
  );
  const visualSequence = lines.filter((line) => !exclusiveContractLineContinuesPreviousVisual(line));
  const visualIndexByLine = new Map(
    visualSequence.map((line, index) => [line.lineNumber, index] as const),
  );
  const orderedMandatoryAiLines = [...mandatoryAiLineNumbers].sort(
    (left, right) =>
      (visualIndexByLine.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (visualIndexByLine.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
  for (let index = 1; index < orderedMandatoryAiLines.length; index += 1) {
    const previousLine = orderedMandatoryAiLines[index - 1]!;
    const currentLine = orderedMandatoryAiLines[index]!;
    const previousVisualIndex = visualIndexByLine.get(previousLine);
    const currentVisualIndex = visualIndexByLine.get(currentLine);
    if (previousVisualIndex === undefined || currentVisualIndex === undefined) continue;
    const hasStrongGalleryBetween = visualSequence
      .slice(previousVisualIndex + 1, currentVisualIndex)
      .some((line) =>
        line.expectation === "semantic" &&
        (strongGalleryByLine.get(line.lineNumber) ?? []).length > 0,
      );
    if (!hasStrongGalleryBetween) {
      errors.push(
        `Mandatory AI lines ${previousLine} and ${currentLine} cannot satisfy the non-adjacent AI/gallery mix because no strongly matched gallery line exists between them.`,
      );
    }
  }
  const aiNeedScore = (line: ExclusiveVisualContractLine): number => {
    const gallery = strongGalleryByLine.get(line.lineNumber) ?? [];
    if (gallery.length === 0) return 10_000;
    const best = semanticCandidateStrength(gallery[0], line.spokenText);
    // Lower coverage/overlap means a literal generated scene offers a clearer
    // semantic advantage. This selects *which* eligible lines use AI; it does
    // not relax the gallery threshold for the lines that remain library-led.
    return Math.round((1 - Math.min(1, best.keywordCoverage)) * 1_000) +
      Math.max(0, 5 - best.keywordOverlap) * 100;
  };
  const aiPreferredCount = aiCandidates.filter((line) => {
    const gallery = strongGalleryByLine.get(line.lineNumber) ?? [];
    if (gallery.length === 0) return true;
    const best = semanticCandidateStrength(gallery[0], line.spokenText);
    return best.keywordCoverage < 0.65 || best.keywordOverlap < 3;
  }).length;
  const desiredAiCount = Math.min(
    maximumAiCount,
    Math.max(minimumAiCount, mandatoryAiLineNumbers.size, aiPreferredCount),
  );
  type AllocationPlan = {
    aiOnlyLineNumbers: Set<number>;
    primaryByLine: Map<number, DapitalLibraryCandidateSummary>;
    score: number;
  };
  let allocationPlan: AllocationPlan | null = null;

  const subsetIsSeparatedByGallery = (selected: ReadonlySet<number>): boolean => {
    const selectedIndexes = [...selected]
      .map((lineNumber) => visualIndexByLine.get(lineNumber))
      .filter((index): index is number => index !== undefined)
      .sort((left, right) => left - right);
    for (let index = 1; index < selectedIndexes.length; index += 1) {
      const previous = selectedIndexes[index - 1];
      const current = selectedIndexes[index];
      if (current - previous <= 1) return false;
      const hasGalleryBetween = visualSequence
        .slice(previous + 1, current)
        .some((line) =>
          line.expectation === "semantic" &&
          !selected.has(line.lineNumber) &&
          (strongGalleryByLine.get(line.lineNumber) ?? []).length > 0,
        );
      if (!hasGalleryBetween) return false;
    }
    return true;
  };

  for (let size = minimumAiCount; size <= maximumAiCount; size += 1) {
    for (const selectedLines of combinations(aiCandidates, size)) {
      const selected = new Set(selectedLines.map((line) => line.lineNumber));
      if ([...mandatoryAiLineNumbers].some((lineNumber) => !selected.has(lineNumber))) continue;
      if (!subsetIsSeparatedByGallery(selected)) continue;
      const requiredLines = lines
        .filter((line) =>
          !selected.has(line.lineNumber) &&
          !exclusiveContractLineContinuesPreviousVisual(line),
        )
        .map((line): RequiredAssetLine => ({
          lineNumber: line.lineNumber,
          // Semantic lines must use strongly relevant, non-promotional
          // library content. Official product/CTA and literal proof preserve
          // their stricter authority pools.
          candidates: forcedPrimaryByLine.has(line.lineNumber)
            ? [forcedPrimaryByLine.get(line.lineNumber)!]
            : line.expectation === "semantic"
              ? strongGalleryByLine.get(line.lineNumber) ?? []
              : approvedByLine.get(line.lineNumber) ?? [],
        }));
      const primaryByLine = allocateUniquePrimaryAssets(requiredLines);
      if (!primaryByLine) continue;
      const galleryContentCount = lines.filter((line) => {
        const primary = primaryByLine.get(line.lineNumber);
        return line.expectation === "semantic" && Boolean(primary && isNonPromotionalGalleryCandidate(primary));
      }).length;
      if (galleryContentCount < 2) continue;
      const score = -Math.abs(size - desiredAiCount) * 100_000 +
        selectedLines.reduce((total, line) => total + aiNeedScore(line), 0);
      if (!allocationPlan || score > allocationPlan.score) {
        allocationPlan = {
          aiOnlyLineNumbers: selected,
          primaryByLine,
          score,
        };
      }
    }
  }

  if (aiCandidates.length < minimumAiCount) {
    errors.push(
      `The script needs at least ${minimumAiCount} concrete semantic concept line${minimumAiCount === 1 ? "" : "s"} eligible for tailored AI stills.`,
    );
  }
  const possibleGalleryContentLines = lines.filter((line) =>
    line.expectation === "semantic" &&
    (strongGalleryByLine.get(line.lineNumber) ?? []).length > 0,
  ).length;
  if (possibleGalleryContentLines < 2) {
    errors.push("Fewer than two strongly matched non-promotional gallery content lines are available for the mixed B-roll plan.");
  }
  if (!allocationPlan && aiCandidates.length >= minimumAiCount) {
    errors.push(
      "Approved visual inventory cannot form a non-adjacent AI/gallery mix with two strongly matched gallery content lines and globally unique assets.",
    );
  }

  if (allocationPlan) {
    const usedAssetIds = new Set(
      [...allocationPlan.primaryByLine.values()].map((candidate) => candidate.clipId),
    );
    for (const line of lines) {
      if (allocationPlan.aiOnlyLineNumbers.has(line.lineNumber)) {
        line.assetIds = [];
        continue;
      }
      if (exclusiveContractLineContinuesPreviousVisual(line)) {
        line.assetIds = [];
        continue;
      }
      const primary = allocationPlan.primaryByLine.get(line.lineNumber);
      if (!primary) {
        errors.push(`Line ${line.lineNumber} did not receive its required globally unique asset.`);
        continue;
      }
      const candidatePool = line.expectation === "semantic"
        ? strongGalleryByLine.get(line.lineNumber) ?? []
        : approvedByLine.get(line.lineNumber) ?? [];
      if (forcedPrimaryByLine.has(line.lineNumber)) {
        // A required authoring anchor is a visual promise, not merely the
        // first option in a rotation pool. Keeping the owner single-asset
        // makes every renderer resolve the exact gallery clip the writer used.
        line.assetIds = [primary.clipId];
        continue;
      }
      const extras: string[] = [];
      for (const candidate of candidatePool) {
        if (candidate.clipId === primary.clipId || usedAssetIds.has(candidate.clipId)) continue;
        usedAssetIds.add(candidate.clipId);
        extras.push(candidate.clipId);
        if (extras.length >= 2) break;
      }
      line.assetIds = [primary.clipId, ...extras];
    }
  }

  return {
    version: "golden-v1",
    companyId: params.companyId,
    referenceId: params.referenceId,
    scriptSha256: createHash("sha256").update(params.script).digest("hex"),
    approved: errors.length === 0,
    errors: [...new Set(errors)],
    lines,
    ...(requiredAuthoringAnchors ? { authoringAnchors: requiredAuthoringAnchors } : {}),
    ...(params.authoringPlanVersion
      ? { authoringPlanVersion: params.authoringPlanVersion }
      : {}),
  };
}

export function validateExclusiveVisualContractBinding(
  contract: ExclusiveVisualContract,
  companyId: string,
  script: string,
): string[] {
  const errors: string[] = [];
  if (contract.version !== "golden-v1") errors.push("Unsupported exclusive visual contract version.");
  const usesCurrentAuthoringPlan =
    contract.authoringPlanVersion === EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION;
  if (contract.authoringPlanVersion !== undefined && !usesCurrentAuthoringPlan) {
    errors.push("Unsupported exclusive visual authoring plan version.");
  }
  if (usesCurrentAuthoringPlan) {
    if (contract.lines.length !== CURRENT_AUTHORING_LINE_COUNT) {
      errors.push(
        `Current exclusive visual authoring plan requires exactly ${CURRENT_AUTHORING_LINE_COUNT} contract lines.`,
      );
    }
    if (!contract.authoringAnchors) {
      errors.push("Current exclusive visual authoring plan requires signed gallery anchors.");
    }
  }
  if (contract.companyId !== companyId) errors.push("Exclusive visual contract company does not match the render request.");
  const hash = createHash("sha256").update(script).digest("hex");
  if (contract.scriptSha256 !== hash) errors.push("Exclusive visual contract does not match the script text.");
  if (!contract.approved || contract.errors.length > 0) errors.push("Exclusive visual contract is not approved.");
  const parsedScript = parseScript(script);
  const parsedLines = parsedScript.map((line) => line.lineNumber);
  const contractLineNumbers = contract.lines.map((line) => line.lineNumber);
  if (
    parsedLines.length !== contractLineNumbers.length ||
    parsedLines.some((lineNumber, index) => contractLineNumbers[index] !== lineNumber)
  ) {
    errors.push("Exclusive visual contract lines do not match the script line order.");
  }
  const assetOwner = new Map<string, number>();
  const aiOnlyLineNumbers = new Set<number>();
  const galleryContentLineNumbers = new Set<number>();
  for (const [index, line] of contract.lines.entries()) {
    const parsedLine = parsedScript[index];
    if (parsedLine) {
      if (line.spokenText !== parsedLine.text) {
        errors.push(
          `Exclusive visual contract line ${line.lineNumber} spoken text does not match the script line.`,
        );
      }
      const expectedExpectation = classifyExclusiveVisualExpectation({
        companyId,
        text: parsedLine.text,
        approvedCtaTokens: defaultCtaTokens(companyId),
      });
      if (line.expectation !== expectedExpectation) {
        errors.push(
          `Exclusive visual contract line ${line.lineNumber} expectation ${line.expectation} does not match script expectation ${expectedExpectation}.`,
        );
      }
      const expectedSlot = slotForLine({
        companyId,
        text: parsedLine.text,
        speaker: parsedLine.manualSpeaker ?? "peter",
        index,
        expectation: expectedExpectation,
      });
      if (line.slot !== expectedSlot) {
        errors.push(
          `Exclusive visual contract line ${line.lineNumber} slot ${line.slot} does not match script slot ${expectedSlot}.`,
        );
      }
    }
    if (!Array.isArray(line.assetIds)) {
      errors.push(`Exclusive visual contract line ${line.lineNumber} has malformed asset ids.`);
      continue;
    }
    if (line.assetIds.length === 0) {
      if (exclusiveContractLineContinuesPreviousVisual(line)) {
        if (!isControlledVisualContinuation({
          text: line.spokenText,
          index,
          expectation: line.expectation,
          slot: line.slot,
        })) {
          errors.push(`Exclusive visual contract line ${line.lineNumber} is not a safe short visual continuation.`);
        }
      } else if (exclusiveContractLineAllowsAiFallback(line)) {
        aiOnlyLineNumbers.add(line.lineNumber);
      } else {
        errors.push(`Exclusive visual contract line ${line.lineNumber} is empty but is not an eligible semantic AI concept line.`);
      }
      continue;
    }
    if (line.continuePreviousVisual) {
      errors.push(`Exclusive visual contract line ${line.lineNumber} cannot continue the previous visual and own assets.`);
    }
    if (
      line.expectation === "semantic" &&
      (line.slot === "hook_graphic" || line.slot === "concept_visual" || line.slot === "reaction_meme")
    ) {
      galleryContentLineNumbers.add(line.lineNumber);
    }
    for (const rawAssetId of line.assetIds) {
      if (typeof rawAssetId !== "string") {
        errors.push(`Exclusive visual contract line ${line.lineNumber} contains a non-string asset id.`);
        continue;
      }
      const assetId = rawAssetId.trim();
      if (!assetId) {
        errors.push(`Exclusive visual contract line ${line.lineNumber} contains a blank asset id.`);
        continue;
      }
      const previousLine = assetOwner.get(assetId);
      if (previousLine !== undefined) {
        errors.push(
          `Exclusive visual asset ${assetId} is assigned to both line ${previousLine} and line ${line.lineNumber}.`,
        );
      } else {
        assetOwner.set(assetId, line.lineNumber);
      }
    }
  }
  if (contract.authoringAnchors) {
    errors.push(...authoringAnchorDefinitionErrors(contract.authoringAnchors, companyId));
    for (const [index, anchor] of contract.authoringAnchors.entries()) {
      const owners = contract.lines.filter((line) => line.assetIds.includes(anchor.clipId));
      if (owners.length !== 1) {
        errors.push(
          `Exclusive visual authoring anchor ${index + 1} must own exactly one contract line.`,
        );
        continue;
      }
      const owner = owners[0];
      const slotIsCorrect = anchor.slot === "hook_graphic"
        ? owner.lineNumber === 1 && owner.slot === "hook_graphic"
        : owner.lineNumber > 1 && owner.slot === "concept_visual";
      if (owner.expectation !== "semantic" || !slotIsCorrect ||
          owner.assetIds[0] !== anchor.clipId ||
          owner.assetIds.length !== 1 ||
          !lineStronglyUsesAuthoringAnchor(anchor, owner.spokenText)) {
        errors.push(
          `Exclusive visual authoring anchor ${index + 1} is not strongly bound to its required primary gallery line.`,
        );
      }
    }
  }
  if (usesCurrentAuthoringPlan) {
    const productLine = contract.lines.find((line) => line.lineNumber === CURRENT_AUTHORING_PRODUCT_LINE);
    if (productLine?.expectation !== "official_product" || productLine.slot !== "product_bridge") {
      errors.push(
        `Current exclusive visual contract line ${CURRENT_AUTHORING_PRODUCT_LINE} is not the official product bridge.`,
      );
    }
    const ctaLine = contract.lines.find((line) => line.lineNumber === CURRENT_AUTHORING_CTA_LINE);
    if (ctaLine?.expectation !== "cta" || ctaLine.slot !== "cta_card") {
      errors.push(
        `Current exclusive visual contract line ${CURRENT_AUTHORING_CTA_LINE} is not the canonical CTA.`,
      );
    }
  }
  for (const line of contract.lines) {
    if (
      line.allowAiConcept &&
      !(
        line.expectation === "semantic" &&
        line.slot === "concept_visual" &&
        // golden-v1 predates the production 10–12 turn contract. Keep tiny
        // cached fixtures/legacy rows bindable, while all real production
        // contracts must still carry a concrete, renderable scene.
        (contract.lines.length < 5 || exclusiveVisualTextAllowsAiConcept(line.spokenText))
      )
    ) {
      errors.push(
        `Exclusive visual contract line ${line.lineNumber} authorizes AI outside a concrete semantic concept line.`,
      );
    }
  }
  // The builder now chooses multiple AI stills for 10–12 turn production
  // scripts. Binding keeps golden-v1 rows with one still compatible; its job
  // is to accept a safe range, not silently rewrite historical contracts.
  const minimumAiCount = contract.authoringAnchors
    ? minimumAiConceptCount(contract.lines.length)
    : 1;
  if (aiOnlyLineNumbers.size < minimumAiCount) {
    errors.push(
      `Exclusive visual contract needs at least ${minimumAiCount} tailored semantic AI concept still${minimumAiCount === 1 ? "" : "s"} for this script length.`,
    );
  }
  const minimumGalleryCount = contract.authoringAnchors
    ? REQUIRED_AUTHORING_GALLERY_ANCHORS
    : contract.lines.length < 5 ? 1 : 2;
  if (galleryContentLineNumbers.size < minimumGalleryCount) {
    errors.push(
      `Exclusive visual contract needs at least ${minimumGalleryCount} non-promotional gallery content line${minimumGalleryCount === 1 ? "" : "s"}.`,
    );
  }
  const visualSequence = contract.lines.filter((line) => !exclusiveContractLineContinuesPreviousVisual(line));
  const aiIndexes = visualSequence
    .map((line, index) => aiOnlyLineNumbers.has(line.lineNumber) ? index : -1)
    .filter((index) => index >= 0);
  for (let index = 1; index < aiIndexes.length; index += 1) {
    const previous = aiIndexes[index - 1];
    const current = aiIndexes[index];
    if (current - previous <= 1) {
      errors.push("Exclusive visual contract cannot place AI concept stills on adjacent visual beats.");
      continue;
    }
    const hasGalleryBetween = visualSequence
      .slice(previous + 1, current)
      .some((line) => galleryContentLineNumbers.has(line.lineNumber));
    if (!hasGalleryBetween) {
      errors.push("Exclusive visual contract must alternate AI concept stills with non-promotional gallery content.");
    }
  }
  return errors;
}

export function isExclusiveVisualContract(value: unknown): value is ExclusiveVisualContract {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<ExclusiveVisualContract>;
  const expectations = new Set<ExclusiveVisualExpectation>([
    "semantic",
    "official_product",
    "literal_source",
    "cta",
  ]);
  const slots = new Set<DapitalLibrarySlot>([
    "hook_graphic",
    "proof_source",
    "concept_visual",
    "reaction_meme",
    "product_bridge",
    "cta_card",
  ]);
  const isLine = (line: unknown): line is ExclusiveVisualContractLine => {
    if (!line || typeof line !== "object" || Array.isArray(line)) return false;
    const item = line as Partial<ExclusiveVisualContractLine>;
    return Number.isInteger(item.lineNumber) && Number(item.lineNumber) > 0 &&
      typeof item.spokenText === "string" &&
      expectations.has(item.expectation as ExclusiveVisualExpectation) &&
      slots.has(item.slot as DapitalLibrarySlot) &&
      typeof item.visualIntent === "string" &&
      (item.approvedFactId === undefined || typeof item.approvedFactId === "string") &&
      (item.sourceReceiptId === undefined || typeof item.sourceReceiptId === "string") &&
      Array.isArray(item.assetIds) && item.assetIds.every((assetId) => typeof assetId === "string") &&
      typeof item.allowAiConcept === "boolean" &&
      (item.continuePreviousVisual === undefined || typeof item.continuePreviousVisual === "boolean");
  };
  const isAnchor = (anchor: unknown): anchor is ExclusiveVisualAuthoringAnchor => {
    if (!anchor || typeof anchor !== "object" || Array.isArray(anchor)) return false;
    const item = anchor as Partial<ExclusiveVisualAuthoringAnchor>;
    return (item.slot === "hook_graphic" || item.slot === "concept_visual") &&
      typeof item.clipId === "string" && item.clipId.trim().length > 0 &&
      typeof item.scene === "string" && item.scene.trim().length > 0 &&
      Array.isArray(item.matchTerms) && item.matchTerms.length >= 3 &&
      item.matchTerms.every((term) => typeof term === "string" && term.trim().length > 0);
  };
  return candidate.version === "golden-v1" &&
    typeof candidate.companyId === "string" &&
    typeof candidate.referenceId === "string" &&
    typeof candidate.scriptSha256 === "string" &&
    typeof candidate.approved === "boolean" &&
    Array.isArray(candidate.errors) && candidate.errors.every((item) => typeof item === "string") &&
    Array.isArray(candidate.lines) && candidate.lines.every(isLine) &&
    (candidate.authoringAnchors === undefined ||
      (Array.isArray(candidate.authoringAnchors) && candidate.authoringAnchors.every(isAnchor))) &&
    (candidate.authoringPlanVersion === undefined ||
      candidate.authoringPlanVersion === EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function exclusiveVisualContractDigest(
  contract: ExclusiveVisualContract,
): string {
  return createHash("sha256").update(canonicalJson(contract)).digest("hex");
}

export function createExclusiveVisualContractAuthority(
  contract: ExclusiveVisualContract,
): ExclusiveVisualContractAuthority {
  return {
    version: "exclusive-contract-authority-v1",
    contract,
    digest: exclusiveVisualContractDigest(contract),
  };
}

export function isExclusiveVisualContractAuthority(
  value: unknown,
): value is ExclusiveVisualContractAuthority {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<ExclusiveVisualContractAuthority>;
  return candidate.version === "exclusive-contract-authority-v1" &&
    isExclusiveVisualContract(candidate.contract) &&
    typeof candidate.digest === "string" &&
    /^[a-f0-9]{64}$/.test(candidate.digest) &&
    candidate.digest === exclusiveVisualContractDigest(candidate.contract);
}
