import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  classifyEvidenceExpectation,
  classifyTopicSourcedEvidenceExpectation,
  defaultCtaTokens,
} from "@/lib/beatTimeline";
import {
  dapitalCandidateSemanticRelevance,
  listDapitalLibraryCandidatesForSlot,
  type BrandLibraryCompanyId,
  type DapitalLibraryCandidateSummary,
  type DapitalLibrarySlot,
} from "@/lib/dapitalBrollLibrary";
import {
  isTopicCardsEnabled,
  type IntegrationStyle,
} from "@/lib/integrationStyle";
import { parseScript } from "@/lib/parseScript";
import type { EvidenceExpectation, PlannedSegment } from "@/lib/types";

export type ExclusiveVisualExpectation = EvidenceExpectation;

export type ExclusiveTrustedSourceReceipt = {
  receiptId: string;
  /** Exact proof_source clip created for this receipt. */
  proofAssetId: string;
  /** Deterministic matching text; never shown as an additional claim. */
  claim: string;
};

/** Current production authority. Visual ownership is resolved after copy is
 * written: a strong approved gallery match wins, otherwise the semantic line
 * receives one AI still opportunity. The old name remains exported because it
 * is part of the workbook/API surface, but the version value deliberately
 * invalidates the retired anchor-and-alternation contracts. */
export const EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION = "semantic-gallery-first-v2" as const;
export const EXCLUSIVE_LEGACY_DYNAMIC_MULTI_AI_PLAN_VERSION = "dynamic-multi-ai-v1" as const;
export type ExclusiveVisualAuthoringPlanVersion =
  | typeof EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION
  | typeof EXCLUSIVE_LEGACY_DYNAMIC_MULTI_AI_PLAN_VERSION;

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

export const EXCLUSIVE_TOPIC_SCOPE_AUTHORITY_VERSION = "exclusive-topic-scope-v1" as const;

/**
 * Persisted, script-bound topic authority. A bare topic id is attribution, not
 * proof that a script came through topic authoring: ids are visible and can be
 * replayed in caller-supplied workbook/API JSON. The bounded FACTS snapshot is
 * carried with the exact accepted script hash so every later inventory,
 * rebuild, and segment-repair boundary can rerun the numeric rail without
 * depending on rolling today/yesterday discovery files.
 *
 * The digest is an HMAC using the existing operator secret. Unlike a bare hash,
 * a caller who can submit workbook/API JSON cannot recalculate it after changing
 * the topic, FACTS, company, or script binding.
 */
export type ExclusiveTopicScopeAuthority = {
  version: typeof EXCLUSIVE_TOPIC_SCOPE_AUTHORITY_VERSION;
  companyId: string;
  topicId: string;
  scriptSha256: string;
  factClaims: string[];
  digest: string;
};

export type ExclusiveVisualContract = {
  version: "golden-v1";
  companyId: string;
  referenceId: string;
  scriptSha256: string;
  approved: boolean;
  errors: string[];
  lines: ExclusiveVisualContractLine[];
  /** Legacy dynamic-multi-ai-v1 metadata. Current production contracts never
   * carry writer anchors. */
  authoringAnchors?: ExclusiveVisualAuthoringAnchor[];
  /** Explicit authority marker for current production inventory. Historical
   * golden-v1 contracts remain readable, but cannot silently acquire the new
   * twelve-turn plan merely because they happen to contain twelve lines. */
  authoringPlanVersion?: ExclusiveVisualAuthoringPlanVersion;
  /** Topic-card brand-integration style (topic-card design §5), stamped at
   * accept time by the exclusive worker script phase when
   * PARKOURFORGE_TOPIC_CARDS is enabled. Absent on every pre-flag contract
   * (flag off = byte-identical). Digest-safe: the contract digest is only
   * ever computed downstream from the already-stamped object. */
  integrationStyle?: IntegrationStyle;
  /** Topic-card authoring attribution (design §3/§5), stamped alongside
   * integrationStyle at script accept time under the same flag. hookFamily
   * feeds forgeFeatureSync's pre-wired HOOK_FAMILY_KEYS contract scan;
   * topicId records which harvested topic authored the script. Absent on
   * every pre-flag contract. */
  hookFamily?: string;
  topicId?: string;
  topicScopeAuthority?: ExclusiveTopicScopeAuthority;
  topicNicheFrame?: string;
  topicScore?: number;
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
const CURRENT_AUTHORING_LINE_COUNT = 12;
const CURRENT_AUTHORING_PRODUCT_LINE = 9;
const CURRENT_AUTHORING_CTA_LINE = 12;

const UNSAFE_OFFICIAL_CAPABILITY_BY_COMPANY: Record<string, RegExp> = {
  dapital: /\b(?:bitcoin|cash|coinbase|crash(?:ed|es|ing)?|crypto(?:currency)?|dump(?:ed|s|ing)?|ethereum|money|nasdaq|nyse|profit(?:able|ed|ing|s)?|pump(?:ed|s|ing)?|robinhood|solana|wall[ _-]?street)\b|new york stock exchange/i,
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
  /** PARKOURFORGE_TOPIC_CARDS only. The line belongs to a script authored from
   * a harvested topic card, so its external facts are already bound to that
   * card's FACTS block and never need a source receipt. Omitted/false =>
   * byte-identical legacy classification. */
  topicSourced?: boolean;
}): ExclusiveVisualExpectation {
  const classify = params.topicSourced === true
    ? classifyTopicSourcedEvidenceExpectation
    : classifyEvidenceExpectation;
  return classify(
    normalizedBody(params.text),
    params.companyId,
    params.approvedCtaTokens ?? [],
  );
}

const TOPIC_SCOPE_SHA256 = /^[a-f0-9]{64}$/;
const TOPIC_SCOPE_MAX_FACTS = 5;
const TOPIC_SCOPE_MAX_CLAIM_CHARS = 1_000;
const TOPIC_SCOPE_MIN_SECRET_CHARS = 32;
const TOPIC_SCOPE_HMAC_CONTEXT = "parkourforge/exclusive-topic-scope/v1\0";

function topicScopeDigestPayload(params: {
  companyId: string;
  topicId: string;
  scriptSha256: string;
  factClaims: readonly string[];
}): string {
  return JSON.stringify({
    version: EXCLUSIVE_TOPIC_SCOPE_AUTHORITY_VERSION,
    companyId: params.companyId,
    topicId: params.topicId,
    scriptSha256: params.scriptSha256,
    factClaims: params.factClaims,
  });
}

function topicScopeDigest(params: {
  companyId: string;
  topicId: string;
  scriptSha256: string;
  factClaims: readonly string[];
}): string | undefined {
  const secret = process.env.OPERATOR_AUTH_SECRET?.trim() ?? "";
  if (secret.length < TOPIC_SCOPE_MIN_SECRET_CHARS) return undefined;
  return createHmac("sha256", secret)
    .update(TOPIC_SCOPE_HMAC_CONTEXT)
    .update(topicScopeDigestPayload(params))
    .digest("hex");
}

function equalTopicScopeDigest(left: string, right: string): boolean {
  if (!TOPIC_SCOPE_SHA256.test(left) || !TOPIC_SCOPE_SHA256.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function normalizedTopicScopeInput(params: {
  companyId: string;
  topicId: string;
  scriptSha256: string;
  factClaims: readonly string[];
}): Omit<ExclusiveTopicScopeAuthority, "version" | "digest"> | undefined {
  const companyId = params.companyId.trim();
  const topicId = params.topicId.trim();
  const factClaims = params.factClaims.map((claim) => claim.normalize("NFKC").replace(/\s+/g, " ").trim());
  if (
    !companyId ||
    !topicId ||
    !TOPIC_SCOPE_SHA256.test(params.scriptSha256) ||
    factClaims.length === 0 ||
    factClaims.length > TOPIC_SCOPE_MAX_FACTS ||
    factClaims.some((claim) => !claim || claim.length > TOPIC_SCOPE_MAX_CLAIM_CHARS)
  ) {
    return undefined;
  }
  return { companyId, topicId, scriptSha256: params.scriptSha256, factClaims };
}

export function createExclusiveTopicScopeAuthority(params: {
  companyId: string;
  topicId: string;
  scriptSha256: string;
  factClaims: readonly string[];
}): ExclusiveTopicScopeAuthority | undefined {
  const normalized = normalizedTopicScopeInput(params);
  if (!normalized) return undefined;
  const digest = topicScopeDigest(normalized);
  if (!digest) return undefined;
  return {
    version: EXCLUSIVE_TOPIC_SCOPE_AUTHORITY_VERSION,
    ...normalized,
    digest,
  };
}

export function isExclusiveTopicScopeAuthority(
  value: unknown,
): value is ExclusiveTopicScopeAuthority {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<ExclusiveTopicScopeAuthority>;
  if (
    candidate.version !== EXCLUSIVE_TOPIC_SCOPE_AUTHORITY_VERSION ||
    typeof candidate.companyId !== "string" ||
    typeof candidate.topicId !== "string" ||
    typeof candidate.scriptSha256 !== "string" ||
    !Array.isArray(candidate.factClaims) ||
    !candidate.factClaims.every((claim) => typeof claim === "string") ||
    typeof candidate.digest !== "string" ||
    !TOPIC_SCOPE_SHA256.test(candidate.digest)
  ) {
    return false;
  }
  const normalized = normalizedTopicScopeInput({
    companyId: candidate.companyId,
    topicId: candidate.topicId,
    scriptSha256: candidate.scriptSha256,
    factClaims: candidate.factClaims,
  });
  if (!normalized) return false;
  const expectedDigest = topicScopeDigest(normalized);
  if (!expectedDigest) return false;
  return candidate.companyId === normalized.companyId &&
    candidate.topicId === normalized.topicId &&
    candidate.scriptSha256 === normalized.scriptSha256 &&
    candidate.factClaims.every((claim, index) => claim === normalized.factClaims[index]) &&
    equalTopicScopeDigest(candidate.digest, expectedDigest);
}

/**
 * Resolve the persisted topic authority for this exact accepted contract.
 * The master flag remains a real kill switch, while an enabled contract no
 * longer expires merely because its discovery card rotated out after 24-48h.
 */
export function exclusiveTopicScopeAuthorityForContract(
  contract: Pick<
    ExclusiveVisualContract,
    "companyId" | "topicId" | "scriptSha256" | "topicScopeAuthority"
  > | undefined,
): ExclusiveTopicScopeAuthority | undefined {
  if (!isTopicCardsEnabled() || !isExclusiveTopicScopeAuthority(contract?.topicScopeAuthority)) {
    return undefined;
  }
  const authority = contract.topicScopeAuthority;
  return authority.companyId === contract.companyId &&
      authority.topicId === contract.topicId &&
      authority.scriptSha256 === contract.scriptSha256
    ? authority
    : undefined;
}

/** THE scope key for every persisted topic relaxation is the complete,
 * digest-valid, script-bound authority — never a caller-supplied id alone. */
export function isTopicAuthoredExclusiveContract(
  contract: Pick<
    ExclusiveVisualContract,
    "companyId" | "topicId" | "scriptSha256" | "topicScopeAuthority"
  > | undefined,
): boolean {
  return exclusiveTopicScopeAuthorityForContract(contract) !== undefined;
}

/**
 * Per-line expectation for a topic-authored contract. A literal external claim
 * that owns a trusted screenshot receipt (topic-card L3) keeps `literal_source`
 * and its exact proof binding; a card-sourced claim with no receipt (L2 — the
 * only grade this VPS can harvest, because chromium will not install) is
 * classified as if the literal-proof prong did not exist. That downgrade is the
 * scoped removal of the receipt-id and proof-asset requirements: the line lands
 * on hook_graphic/concept_visual, becomes AI-concept eligible, and never enters
 * a proof_source slot it cannot honestly fill. CTA and official-product lines
 * are unaffected, so the product/CTA official-asset hierarchy is untouched.
 */
function topicSourcedLineExpectation(params: {
  companyId: string;
  text: string;
  approvedCtaTokens?: readonly string[];
  hasTrustedReceipt: boolean;
}): ExclusiveVisualExpectation {
  const raw = classifyExclusiveVisualExpectation({
    companyId: params.companyId,
    text: params.text,
    approvedCtaTokens: params.approvedCtaTokens,
  });
  if (raw !== "literal_source" || params.hasTrustedReceipt) return raw;
  return classifyExclusiveVisualExpectation({
    companyId: params.companyId,
    text: params.text,
    approvedCtaTokens: params.approvedCtaTokens,
    topicSourced: true,
  });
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

const RECEIPT_MATCH_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "was", "were",
  "are", "has", "have", "had", "into", "about", "after", "before",
]);

function receiptMatchTokens(text: string): Set<string> {
  return new Set(
    text
      .normalize("NFKC")
      .toLowerCase()
      .split(/[^a-z0-9.%$]+/)
      .filter((token) => token.length > 2 && !RECEIPT_MATCH_STOP_WORDS.has(token)),
  );
}

function receiptNumberTokens(text: string): Set<string> {
  return new Set([...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) =>
    match[0]
      .replace(/,/g, "")
      .replace(/\.0+$/, "")
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "")
  ));
}

function selectTrustedSourceReceipt(
  spokenText: string,
  receipts: readonly ExclusiveTrustedSourceReceipt[],
): ExclusiveTrustedSourceReceipt | undefined {
  const wanted = receiptMatchTokens(spokenText);
  const wantedNumbers = receiptNumberTokens(spokenText);
  const ranked = [...receipts]
    .map((receipt) => {
      const offered = receiptMatchTokens(receipt.claim);
      let overlap = 0;
      for (const token of wanted) {
        if (offered.has(token)) overlap += /\d/.test(token) ? 5 : 1;
      }
      return { receipt, overlap };
    })
    .sort((left, right) =>
      right.overlap - left.overlap ||
      left.receipt.receiptId.localeCompare(right.receipt.receiptId)
    );
  const best = ranked[0];
  // A one-token entity overlap is not enough to prove the spoken claim, and
  // with multiple receipts a tie would choose an arbitrary screenshot. Fail
  // closed and let the contract report a missing trusted receipt instead.
  if (
    !best ||
    best.overlap < 2 ||
    (receipts.length > 1 && ranked[1]?.overlap === best.overlap)
  ) return undefined;
  // One visual-contract line can bind only one receipt. Every number spoken
  // on that line therefore has to live on the selected receipt itself; a
  // writer may not splice two separately proven facts into one sentence and
  // show only one of their screenshots.
  const offeredNumbers = receiptNumberTokens(best.receipt.claim);
  if ([...wantedNumbers].some((token) => !offeredNumbers.has(token))) return undefined;
  return best.receipt;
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

/** Operator rule for hooks: retention value beats lexical relevance. The
 * collected hook/meme libraries (IShowSpeed-style reactions, shock clips)
 * always outrank generic stock, which only fills when no collected hook
 * material exists at all. */
const HOOK_LIBRARY_MANIFEST_PATTERN = /meme|hook|family[-_ ]?guy/i;

function hookCandidateRank(
  left: DapitalLibraryCandidateSummary,
  right: DapitalLibraryCandidateSummary,
): number {
  const hookTag = (candidate: DapitalLibraryCandidateSummary) =>
    (candidate.hookUseCases?.length ?? 0) > 0 ? 1 : 0;
  const memePool = (candidate: DapitalLibraryCandidateSummary) =>
    HOOK_LIBRARY_MANIFEST_PATTERN.test(candidate.sourceManifest ?? "") ||
    candidate.memeCategories.length > 0
      ? 1
      : 0;
  return (
    hookTag(right) - hookTag(left) ||
    memePool(right) - memePool(left) ||
    right.score - left.score ||
    left.clipId.localeCompare(right.clipId)
  );
}

/** Keep the retention-first hook pool, but do not pin every similar script to
 * its single top row forever. Candidates inside the same hook/meme tier and a
 * negligible score band are quality-equivalent; pick among them from the
 * exact script hash so retries stay deterministic while adjacent videos gain
 * a different opening. */
function diverseHookCandidate(
  candidates: readonly DapitalLibraryCandidateSummary[],
  scriptSeed: string,
  referenceId?: string,
): DapitalLibraryCandidateSummary | undefined {
  const ranked = [...candidates].sort(hookCandidateRank);
  const best = ranked[0];
  if (!best) return undefined;
  const hookTag = (candidate: DapitalLibraryCandidateSummary) =>
    (candidate.hookUseCases?.length ?? 0) > 0 ? 1 : 0;
  const memePool = (candidate: DapitalLibraryCandidateSummary) =>
    HOOK_LIBRARY_MANIFEST_PATTERN.test(candidate.sourceManifest ?? "") ||
    candidate.memeCategories.length > 0
      ? 1
      : 0;
  const cohort = ranked.filter((candidate) =>
    hookTag(candidate) === hookTag(best) &&
    memePool(candidate) === memePool(best) &&
    candidate.score >= best.score - 4
  );
  // Golden inventory references are a real ordered sequence (G58, G59, ...).
  // Use that ordinal when available so adjacent releases cannot collide in an
  // otherwise identical quality cohort. Non-sequential/ad-hoc references keep
  // the exact-script hash fallback, preserving deterministic retries.
  const referenceOrdinal = referenceId?.trim().match(/(?:^|\D)(\d+)\D*$/u)?.[1];
  const bucket = referenceOrdinal
    ? Number.parseInt(referenceOrdinal, 10)
    : Number.parseInt(
      createHash("sha256").update(scriptSeed).digest("hex").slice(0, 8),
      16,
    );
  return cohort[bucket % cohort.length] ?? best;
}

function officialFirstAppearanceRank(candidate: DapitalLibraryCandidateSummary): number {
  const idText = [
    candidate.clipId,
    candidate.summary ?? "",
    candidate.assetIntents.join(" "),
  ].join(" ").toLowerCase();
  const adHint = /\bad\b|official[_-]?ad|advert|intro|promo|commercial|brand[ _-]?film/.test(idText);
  if (candidate.mediaType === "video" && adHint) return 0;
  if (candidate.mediaType === "video") return 1;
  if (adHint) return 2;
  return 3;
}

function isNonPromotionalGalleryCandidate(candidate: DapitalLibraryCandidateSummary): boolean {
  const roles = candidate.librarySlotTypes;
  // Official/product assets own the explicit product/CTA beats. They must
  // never leak back into an editorial semantic beat merely because a manifest
  // also tagged the same clip as a generic concept visual.
  return !isOfficialCandidate(candidate) && roles.some((role) =>
    role === "hook_graphic" ||
    role === "proof_source" ||
    role === "concept_visual" ||
    role === "reaction_meme"
  ) && !roles.some((role) => role === "product_bridge" || role === "cta_card");
}

type SemanticCandidateStrength = {
  keywordOverlap: number;
  keywordCoverage: number;
  reactionCategoryOverlap: number;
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
    reactionCategoryOverlap: candidate.reactionCategoryOverlap ?? 0,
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
  return (
    candidate.slot === "reaction_meme" && relevance.reactionCategoryOverlap > 0
  ) || isStrongSemanticRelevance(relevance);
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

function candidateMetadataText(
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
  return candidateMetadataText(candidate, includeClipId)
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

function compareSemanticGalleryCandidates(
  spokenText: string,
  left: DapitalLibraryCandidateSummary,
  right: DapitalLibraryCandidateSummary,
): number {
  const leftStrength = semanticCandidateStrength(left, spokenText);
  const rightStrength = semanticCandidateStrength(right, spokenText);
  return rightStrength.keywordCoverage - leftStrength.keywordCoverage ||
    rightStrength.keywordOverlap - leftStrength.keywordOverlap ||
    rightStrength.reactionCategoryOverlap - leftStrength.reactionCategoryOverlap ||
    rightStrength.score - leftStrength.score ||
    left.clipId.localeCompare(right.clipId);
}

export function exclusiveContractLineAllowsAiFallback(
  line: ExclusiveVisualContractLine | undefined,
): boolean {
  return Boolean(
    line &&
    line.assetIds.length === 0 &&
    line.expectation === "semantic" &&
    line.slot !== "proof_source" &&
    line.slot !== "product_bridge" &&
    line.slot !== "cta_card" &&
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
    // This is server-side availability preflight, not writer vocabulary.
    // Per-line contracts apply strict semantic matching only after the copy
    // has passed its own quality gates.
    return [slot, approvedCandidates(candidates, expectation, query, slot, false, params.companyId)] as const;
  }));
  const bySlot = Object.fromEntries(entries) as Partial<Record<DapitalLibrarySlot, DapitalLibraryCandidateSummary[]>>;
  const errors: string[] = [];
  for (const slot of ["product_bridge", "cta_card"] as const) {
    if ((bySlot[slot] ?? []).length === 0) errors.push(`No approved ${slot} asset is available for ${params.referenceId}.`);
  }
  // Content gallery is opportunistic. A missing or weak semantic match is an
  // AI fallback decision after the script exists, not a reason to block the
  // writer or force stock-footage vocabulary into dialogue.
  return {
    companyId: params.companyId,
    referenceId: params.referenceId,
    approved: errors.length === 0,
    errors,
    slots: bySlot,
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
    ...Object.values(palette.slots).flatMap((candidates) =>
      (candidates ?? []).map((candidate) => candidate.clipId),
    ),
  ].map((clipId) => clipId.trim()).filter(Boolean))];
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

export function exclusiveVisualWriterChecklist(
  palettes: readonly ExclusiveVisualPalette[],
): string {
  const references = [...new Set(palettes.map((palette) => palette.referenceId))];
  return [
    `EXCLUSIVE VISUAL HANDOFF FOR ${references.join(", ") || "EACH ASSIGNED REFERENCE"}:`,
    "Prioritize coherent, natural, source-safe dialogue. Never copy stock tags, asset ids, or planner metadata into spoken text.",
    "The server—not the writer—chooses a strong approved gallery match per semantic line and falls back to one AI still when no usable match exists. There is no writer-side gallery quota, AI quota, or alternation puzzle.",
    "Product, literal proof, and CTA visuals remain real/official only and never use AI.",
  ].join(" ");
}


export async function buildExclusiveVisualContract(params: {
  companyId: string;
  referenceId: string;
  script: string;
  approvedCtaTokens?: readonly string[];
  /** integration_style=none keeps the current twelve-line authority but
   * deliberately removes product and CTA expectations from the script. */
  integrationStyle?: IntegrationStyle;
  /** Topic-card L3 exact receipt bindings. Prefer this over the legacy
   * receipt-id-only input so a literal line can use only its own screenshot,
   * never another approved proof clip from the same library pool. */
  sourceReceipts?: readonly ExclusiveTrustedSourceReceipt[];
  sourceReceiptIds?: readonly string[];
  /** Harvested topic card that authored this script (PARKOURFORGE_TOPIC_CARDS
   * only). The builder converts this internal authoring input into a bounded,
   * script-hash-bound authority. A persisted/caller-supplied topicId alone can
   * never open the news relaxations. */
  topicScope?: {
    topicId: string;
    factClaims: readonly string[];
  };
  authoringPlanVersion?: typeof EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION;
  candidateLoader?: CandidateLoader;
}): Promise<ExclusiveVisualContract> {
  const loader = params.candidateLoader ?? listDapitalLibraryCandidatesForSlot;
  const parsed = parseScript(params.script);
  const requestedAuthoringPlanVersion: unknown = params.authoringPlanVersion;
  const usesCurrentAuthoringPlan =
    requestedAuthoringPlanVersion === EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION;
  const contentOnly = params.integrationStyle === "none";
  const scriptSha256 = createHash("sha256").update(params.script).digest("hex");
  const errors: string[] = requestedAuthoringPlanVersion !== undefined && !usesCurrentAuthoringPlan
    ? ["Unsupported exclusive visual authoring plan version."]
    : [];
  const trustedSourceReceipts = (params.sourceReceipts ?? []).filter((receipt) =>
    receipt.receiptId.trim() && receipt.proofAssetId.trim() && receipt.claim.trim()
  );
  const legacySourceReceiptIds = [...new Set((params.sourceReceiptIds ?? []).filter(Boolean))];
  // The master flag is a real kill switch. With it off, even an internal
  // topicScope input is ignored and the returned contract remains byte-shaped
  // like legacy authoring. With it on, the scope is bound to this exact script.
  const topicScopeAuthority = isTopicCardsEnabled() && params.topicScope
    ? createExclusiveTopicScopeAuthority({
        companyId: params.companyId,
        topicId: params.topicScope.topicId,
        scriptSha256,
        factClaims: params.topicScope.factClaims,
      })
    : undefined;
  const topicId = topicScopeAuthority?.topicId ?? "";
  const topicSourced = topicScopeAuthority !== undefined;
  if (isTopicCardsEnabled() && params.topicScope && !topicScopeAuthority) {
    errors.push("Topic scope authority could not be signed or its authoring input is invalid.");
  }
  const lines: ExclusiveVisualContractLine[] = [];
  const approvedByLine = new Map<number, DapitalLibraryCandidateSummary[]>();
  const strongGalleryByLine = new Map<number, DapitalLibraryCandidateSummary[]>();
  const semanticFallbackByLine = new Map<number, DapitalLibraryCandidateSummary[]>();
  for (const [index, segment] of parsed.entries()) {
    const literalExpectation = classifyExclusiveVisualExpectation({
      companyId: params.companyId,
      text: segment.text,
      approvedCtaTokens: params.approvedCtaTokens,
    });
    const selectedTrustedReceipt = literalExpectation === "literal_source"
      ? selectTrustedSourceReceipt(segment.text, trustedSourceReceipts)
      : undefined;
    // Topic-card scope only: a card-sourced claim without a trusted receipt is
    // no longer a proof line. See topicSourcedLineExpectation.
    const expectation = topicSourced
      ? topicSourcedLineExpectation({
          companyId: params.companyId,
          text: segment.text,
          approvedCtaTokens: params.approvedCtaTokens,
          hasTrustedReceipt: selectedTrustedReceipt !== undefined,
        })
      : literalExpectation;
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
    ).filter((candidate) =>
      !selectedTrustedReceipt || candidate.clipId === selectedTrustedReceipt.proofAssetId
    );
    approvedByLine.set(segment.lineNumber, approved);
    const strongGallery = approved
      .filter((candidate) => isStrongSemanticGalleryCandidate(candidate, segment.text))
      .sort((left, right) => compareSemanticGalleryCandidates(segment.text, left, right));
    strongGalleryByLine.set(segment.lineNumber, strongGallery);
    // Operator hierarchy: the curated library outranks AI. Approved clips
    // that matched a spoken-line keyword (score>=55 + overlap>0) are a valid
    // second tier below the strong-match bar; AI is the LAST tier, not the
    // default for every concept line.
    const semanticFallback = expectation === "semantic"
      ? approved
          .filter((candidate) => isNonPromotionalGalleryCandidate(candidate))
          .sort((left, right) => compareSemanticGalleryCandidates(segment.text, left, right))
      : [];
    if (expectation === "semantic" && slot === "hook_graphic") {
      // Hook lines are retention plays, not lexical matches: the collected
      // hook/meme libraries always outrank keyword-matched generic stock
      // (operator: a random rocket stock clip at the hook is a weak hook; an
      // IShowSpeed-style reaction keeps people watching).
      const hookPool = uniqueCandidates(
        approvedCandidates(candidates, expectation, segment.text, slot, false, params.companyId),
      )
        .filter((candidate) => isNonPromotionalGalleryCandidate(candidate))
        .sort(hookCandidateRank);
      semanticFallback.splice(0, semanticFallback.length, ...hookPool);
    }
    semanticFallbackByLine.set(segment.lineNumber, semanticFallback);
    // Copy quality is authoritative. Any semantic beat without a usable
    // approved gallery match may receive one AI still; proof, product, and CTA
    // expectations remain ineligible by construction. Short reaction turns
    // can intentionally continue the prior visual without spending an image.
    const allowAiConcept = !continuePreviousVisual && expectation === "semantic";
    const sourceReceiptId = expectation === "literal_source"
      ? selectedTrustedReceipt?.receiptId ?? legacySourceReceiptIds[0]
      : undefined;
    // Both literal-proof gates below are now scoped OFF for topic-card news by
    // construction: a card-sourced claim without a trusted receipt is never
    // `literal_source`, so it needs neither a receipt id nor a real proof
    // asset. They stay fully armed for evergreen/legacy scripts and for a
    // receipted L3 topic line, which still binds its own exact screenshot.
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
      // Assigned only after every line has been assessed against the same
      // strong-match threshold.
      assetIds: [],
      allowAiConcept,
      continuePreviousVisual,
    });
  }
  if (usesCurrentAuthoringPlan) {
    if (lines.length !== CURRENT_AUTHORING_LINE_COUNT) {
      errors.push(
        `Current exclusive visual authoring plan requires exactly ${CURRENT_AUTHORING_LINE_COUNT} dialogue lines.`,
      );
    }
    if (contentOnly) {
      if (lines.some((line) => line.expectation === "official_product" || line.expectation === "cta")) {
        errors.push("Content-only exclusive visual authority cannot contain a product or CTA line.");
      }
    } else {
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
  }
  if (
    topicSourced &&
    params.integrationStyle === "receipt" &&
    !lines.some((line) => Boolean(line.sourceReceiptId))
  ) {
    errors.push("Receipt integration requires a screenshot-grade source receipt bound to a spoken fact.");
  }
  // Resolve each line independently. A strong approved gallery match always
  // wins, even when the same best-fit clip also served an earlier line. AI is
  // reserved for a real semantic gap, not for enforcing global uniqueness.
  const firstOfficialLine = lines.find((line) => line.expectation === "official_product");
  for (const line of lines) {
    if (exclusiveContractLineContinuesPreviousVisual(line)) {
      line.assetIds = [];
      continue;
    }
    if (line.expectation === "semantic") {
      const gallery = strongGalleryByLine.get(line.lineNumber) ?? [];
      const fallback = semanticFallbackByLine.get(line.lineNumber) ?? [];
      // Hook lines pick from the hook-ranked pool first (collected memes and
      // shock clips over keyword-matched generic stock); other semantic lines
      // keep strong-relevance first.
      const primary = line.slot === "hook_graphic"
        ? topicSourced
          // A real news hook should open on the strongest literal/semantic
          // match when one exists. A weak lexical match (for example a generic
          // interview clip for an AMD revenue story) throws away the card's
          // information advantage, so a topic hook goes to an AI concept
          // instead of filling from the weak/retention pool.
          ? gallery[0]
          : diverseHookCandidate(fallback, `${scriptSha256}:${line.lineNumber}`, params.referenceId) ?? gallery[0]
        : gallery[0] ?? fallback[0];
      if (primary) {
        line.assetIds = [primary.clipId];
      } else if (line.allowAiConcept) {
        line.assetIds = [];
      } else {
        errors.push(
          `Line ${line.lineNumber} has no usable approved gallery asset and cannot use an AI semantic fallback.`,
        );
      }
      continue;
    }
    const approvedForLine = approvedByLine.get(line.lineNumber) ?? [];
    // The brand's first appearance must be the polished official promo VIDEO,
    // never a static UI capture (operator rule, ported from the good-66
    // renderer's officialAdIntro block which a bound contract bypasses).
    const ranked = line === firstOfficialLine
      ? [...approvedForLine].sort(
          (left, right) =>
            officialFirstAppearanceRank(left) - officialFirstAppearanceRank(right),
        )
      : approvedForLine;
    const primary = ranked[0];
    if (primary) line.assetIds = [primary.clipId];
  }

  return {
    version: "golden-v1",
    companyId: params.companyId,
    referenceId: params.referenceId,
    scriptSha256,
    approved: errors.length === 0,
    errors: [...new Set(errors)],
    lines,
    ...(usesCurrentAuthoringPlan
      ? { authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION }
      : {}),
    ...(params.integrationStyle ? { integrationStyle: params.integrationStyle } : {}),
    // Carrying the key on the contract itself is what keeps the topic scope
    // alive through the render-time rebuild; without it every relaxation above
    // would re-block at preflight on a contract that no longer knows it is a
    // news script. Absent (and therefore digest-identical) for legacy builds.
    ...(topicSourced ? { topicId, topicScopeAuthority } : {}),
  };
}

export function validateExclusiveVisualContractBinding(
  contract: ExclusiveVisualContract,
  companyId: string,
  script: string,
): string[] {
  const errors: string[] = [];
  if (contract.version !== "golden-v1") errors.push("Unsupported exclusive visual contract version.");
  const topicAuthored = isTopicAuthoredExclusiveContract(contract);
  if ((contract.topicId !== undefined || contract.topicScopeAuthority !== undefined) && !topicAuthored) {
    errors.push("Exclusive visual contract topic scope authority is missing, disabled, malformed, or not bound to this script.");
  }
  const usesCurrentAuthoringPlan =
    contract.authoringPlanVersion === EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION;
  const contentOnly = contract.integrationStyle === "none";
  const usesLegacyAuthoringPlan =
    contract.authoringPlanVersion === EXCLUSIVE_LEGACY_DYNAMIC_MULTI_AI_PLAN_VERSION;
  if (contract.authoringPlanVersion !== undefined &&
      !usesCurrentAuthoringPlan && !usesLegacyAuthoringPlan) {
    errors.push("Unsupported exclusive visual authoring plan version.");
  }
  if (usesLegacyAuthoringPlan) {
    errors.push("Legacy dynamic-multi-ai-v1 authority is readable but cannot authorize current production.");
  }
  if (usesCurrentAuthoringPlan) {
    if (contract.lines.length !== CURRENT_AUTHORING_LINE_COUNT) {
      errors.push(
        `Current exclusive visual authoring plan requires exactly ${CURRENT_AUTHORING_LINE_COUNT} contract lines.`,
      );
    }
    if (contract.authoringAnchors !== undefined) {
      errors.push("Current exclusive visual authoring plan must not carry retired writer anchor metadata.");
    }
  }
  if (
    topicAuthored &&
    contract.integrationStyle === "receipt" &&
    !contract.lines.some((line) => Boolean(line.sourceReceiptId))
  ) {
    errors.push("Receipt integration has no screenshot-grade source receipt bound to a spoken fact.");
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
  for (const [index, line] of contract.lines.entries()) {
    const parsedLine = parsedScript[index];
    if (parsedLine) {
      if (line.spokenText !== parsedLine.text) {
        errors.push(
          `Exclusive visual contract line ${line.lineNumber} spoken text does not match the script line.`,
        );
      }
      // A topic-authored contract re-derives with the same receipt-aware
      // downgrade the build used, so expectation/slot agree instead of firing
      // a spurious mismatch at every render boundary.
      const expectedExpectation = topicAuthored
        ? topicSourcedLineExpectation({
            companyId,
            text: parsedLine.text,
            approvedCtaTokens: defaultCtaTokens(companyId),
            hasTrustedReceipt: Boolean(line.sourceReceiptId?.trim()),
          })
        : classifyExclusiveVisualExpectation({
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
    if (line.expectation === "literal_source" && !line.sourceReceiptId?.trim()) {
      errors.push(`Exclusive visual contract line ${line.lineNumber} has a literal claim without its source receipt.`);
    }
    if (line.expectation !== "literal_source" && line.sourceReceiptId !== undefined) {
      errors.push(`Exclusive visual contract line ${line.lineNumber} carries a source receipt outside a literal claim.`);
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
        // Valid semantic AI fallback. There is intentionally no global AI
        // quota or adjacency rule; this decision belongs to the line.
      } else {
        errors.push(`Exclusive visual contract line ${line.lineNumber} is empty but is not an eligible semantic AI concept line.`);
      }
      continue;
    }
    if (line.continuePreviousVisual) {
      errors.push(`Exclusive visual contract line ${line.lineNumber} cannot continue the previous visual and own assets.`);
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
    }
  }
  if (usesCurrentAuthoringPlan) {
    if (contentOnly) {
      if (contract.lines.some((line) => line.expectation === "official_product" || line.expectation === "cta")) {
        errors.push("Content-only exclusive visual contract contains a product or CTA line.");
      }
    } else {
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
  }
  for (const line of contract.lines) {
    if (
      line.allowAiConcept &&
      !(
        line.expectation === "semantic" &&
        line.slot !== "proof_source" &&
        line.slot !== "product_bridge" &&
        line.slot !== "cta_card" &&
        !line.continuePreviousVisual
      )
    ) {
      errors.push(
        `Exclusive visual contract line ${line.lineNumber} authorizes AI outside a semantic fallback line.`,
      );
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
      candidate.authoringPlanVersion === EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION ||
      candidate.authoringPlanVersion === EXCLUSIVE_LEGACY_DYNAMIC_MULTI_AI_PLAN_VERSION) &&
    // Topic attribution is caller-supplied on this boundary, so it must at
    // least be the right shape. Topic relaxation is decided separately by the
    // complete script-bound authority; an id by itself is inert attribution.
    (candidate.topicId === undefined || typeof candidate.topicId === "string") &&
    (candidate.topicScopeAuthority === undefined ||
      (
        isExclusiveTopicScopeAuthority(candidate.topicScopeAuthority) &&
        candidate.topicScopeAuthority.companyId === candidate.companyId &&
        candidate.topicScopeAuthority.topicId === candidate.topicId &&
        candidate.topicScopeAuthority.scriptSha256 === candidate.scriptSha256
      )) &&
    (candidate.hookFamily === undefined || typeof candidate.hookFamily === "string") &&
    (candidate.topicNicheFrame === undefined || typeof candidate.topicNicheFrame === "string") &&
    (candidate.topicScore === undefined ||
      (typeof candidate.topicScore === "number" && Number.isFinite(candidate.topicScore)));
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    // Skip undefined-valued keys so the digest follows JSON semantics: the
    // server digests its in-memory contract, but JSON.stringify drops
    // undefined keys from the HTTP response, so a client recomputing over
    // the round-tripped contract must produce the identical canonical form.
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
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
