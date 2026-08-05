import "server-only";

import { readFile } from "node:fs/promises";

import type { ExclusiveGoldenProductionAssignment } from "@/lib/exclusiveGoldenCorpus";
import {
  isTopicCardsEnabled,
  resolveIntegrationStyleWeights,
  selectIntegrationStyle,
  type IntegrationStyle,
} from "@/lib/integrationStyle";
import {
  isTopicCompanyId,
  topicCardFilePath,
  utcDateKey,
  validateTopicCardFile,
  type TopicCard,
  type TopicCardFile,
  type TopicReceiptGrade,
} from "@/lib/topicCards/topicCardSchema";

/**
 * Topic-card authoring — component B of the nutritious-front-content pipeline
 * (docs/selfimprove/topic-card-design.md §3): the single flag-gated swap that
 * turns harvested topic cards into golden-shaped assignment briefs for
 * generateCompanyScripts, plus the per-number authoring bindings (integration
 * style, receipt ids, reviewer FACTS) the generator threads through its
 * existing gates.
 *
 * PARKOURFORGE_TOPIC_CARDS off => applyExclusiveTopicCardAssignments returns
 * the caller's assignment array object-identical with zero bindings and never
 * touches the filesystem or any topic env knob, keeping every legacy call
 * byte-identical (design L0).
 *
 * Degradation ladder here (§6): L1 no/stale/invalid card -> 100% golden
 * briefs, one warn; L2 topic without full screenshot-grade receipts -> topic
 * brief with narrative-grade FACTS and no receipt ids (claims gate stays
 * fully strict); L3 all-screenshot topic -> FACTS carry [receipt:fact_id]
 * tags and the fact ids flow into the existing source-receipt mechanism.
 */

export type ExclusiveTopicAssignmentBinding = {
  integrationStyle: IntegrationStyle;
  /** Analytics dimension for forgeFeatureSync's pre-wired HOOK_FAMILY_KEYS
   * contract scan; topic-bound scripts open on the card's curiosity gap. */
  hookFamily: "curiosity_gap" | "golden_reference";
  /** Present only for topic-bound numbers; golden-bound numbers under the
   * flag still draw an integration style but carry no topic. */
  topic?: {
    topicId: string;
    nicheFrame: string;
    score: number;
    receiptGrade: TopicReceiptGrade;
    /** fact_ids usable as source receipts — non-empty only when EVERY fact
     * exposed in the bounded writer brief is screenshot-grade (L3). */
    receiptIds: readonly string[];
    /** Exact receipt -> proof-asset bindings. The visual contract uses these
     * to prevent an unrelated approved screenshot from satisfying a factual
     * line merely because both are in the proof_source pool. */
    receipts: readonly ExclusiveTopicReceiptBinding[];
    /** Claims for the reviewer's per-script FACTS block. */
    factClaims: readonly string[];
    /** Semantic-review-approved 0-2s factual opener. Content-only scripts use
     * this exact sentence so the writer cannot strengthen legal or causal
     * modality while trying to make the hook punchier. */
    openingClaim: string;
    /** Semantic-review-approved mechanism. Content-only scripts use this
     * exact sentence on turn 9 so a thin receipt cannot be expanded into a
     * stronger completed outcome late in the dialogue. */
    mechanismClaim: string;
    /** Semantic-review-approved editorial closer for zero-ad scripts. */
    closingClaim: string;
  };
};

export type ExclusiveTopicReceiptBinding = {
  receiptId: string;
  proofAssetId: string;
  claim: string;
};

export type ExclusiveTopicAuthoring = {
  assignments: readonly ExclusiveGoldenProductionAssignment[];
  /** Keyed by reserved script number. Empty when the flag is off. */
  bindings: ReadonlyMap<number, ExclusiveTopicAssignmentBinding>;
};

const TOPIC_CARD_MAX_AGE_MS = 36 * 60 * 60 * 1000;
const TOPIC_CARD_MAX_BYTES = 512 * 1024;
const TOPIC_BRIEF_MAX_FACTS = 5;
const TOPIC_PROMPT_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|\p{Cf}/u;

/** Mix ratio (§3): share of reserved script numbers that receive a topic
 * brief, deterministic by script number so re-runs and partial batches
 * agree. PARKOURFORGE_NEWS_RATIO_<COMPANY> falls back to
 * PARKOURFORGE_NEWS_RATIO, default 0.6, clamped to [0, 1]. */
export function exclusiveNewsRatio(
  companyId: string,
  env: Record<string, string | undefined> = process.env,
): number {
  const perCompany = env[
    `PARKOURFORGE_NEWS_RATIO_${companyId.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`
  ]?.trim();
  const parsed = Number.parseFloat(perCompany || env.PARKOURFORGE_NEWS_RATIO?.trim() || "0.6");
  if (!Number.isFinite(parsed)) return 0.6;
  return Math.max(0, Math.min(1, parsed));
}

/** `(number-1) % 10 < round(ratio*10)` (§3): the first round(ratio*10)
 * numbers of every decade are topic slots. */
export function isExclusiveTopicSlot(scriptNumber: number, ratio: number): boolean {
  const boundedRatio = Math.max(0, Math.min(1, ratio));
  return (Math.max(1, Math.trunc(scriptNumber)) - 1) % 10 < Math.round(boundedRatio * 10);
}

/** Absolute zero-based rank among topic slots. The worker authors one script
 * per request, so a request-local `topicSlotRank++` resets to zero on every
 * job and silently assigns topics[0] forever. Deriving the rank from the
 * reserved script number makes one-job and batch authoring choose the same
 * round-robin topic. */
export function exclusiveTopicSlotRank(
  scriptNumber: number,
  ratio: number,
): number | undefined {
  const boundedRatio = Math.max(0, Math.min(1, ratio));
  const slotsPerDecade = Math.round(boundedRatio * 10);
  if (slotsPerDecade <= 0) return undefined;
  const zeroBased = Math.max(1, Math.trunc(scriptNumber)) - 1;
  const withinDecade = zeroBased % 10;
  if (withinDecade >= slotsPerDecade) return undefined;
  return Math.floor(zeroBased / 10) * slotsPerDecade + withinDecade;
}

/** Card text enters a paid writer prompt; anything that survives schema
 * validation but is not plain single-line prose fails here and demotes the
 * slot to its golden brief. */
function topicPromptText(value: string, maxLength: number, label: string): string {
  const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (
    normalized.length === 0 ||
    normalized.length > maxLength ||
    TOPIC_PROMPT_CONTROL.test(normalized) ||
    normalized.includes("\\")
  ) {
    throw new Error(`topic card field ${label} is not prompt-safe`);
  }
  return normalized;
}

/** Screenshot-grade fact ids for the source-receipt path. A single text_only
 * fact degrades the whole topic to narrative-grade (L2) so the strict claims
 * gate stays fully closed for it. */
export function topicReceiptIds(topic: TopicCard): readonly string[] {
  const visibleFacts = topic.facts.slice(0, TOPIC_BRIEF_MAX_FACTS);
  return visibleFacts.every((fact) => fact.receipt_grade === "screenshot")
    ? visibleFacts.map((fact) => fact.fact_id)
    : [];
}

export function topicReceiptBindings(
  topic: TopicCard,
): readonly ExclusiveTopicReceiptBinding[] {
  if (topicReceiptIds(topic).length === 0) return [];
  return topic.facts.slice(0, TOPIC_BRIEF_MAX_FACTS).map((fact) => ({
    receiptId: fact.fact_id,
    proofAssetId: fact.proof_asset_id!,
    claim: fact.claim,
  }));
}

function normalizedNumberValue(raw: string): string {
  return raw
    .replace(/,/g, "")
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
}

/** Invisible marks that could otherwise split a digit run into two tokens. */
const ZERO_WIDTH_MARKS = /[\u200B-\u200D\u2060\uFEFF]/g;

/**
 * Magnitude/unit tokens that change what a number MEANS. Comparing bare digits
 * as a set is magnitude blind: a FACTS line reading "12 percent of listed
 * tokens" would authorize the dialogue "12 billion dollars" or "12 million
 * users", because the only token compared was "12". A dialogue number that
 * carries one of these must find a FACTS number carrying the same one.
 */
const NUMERIC_MAGNITUDES: Readonly<Record<string, string>> = {
  percent: "percent",
  percentage: "percent",
  percentages: "percent",
  pct: "percent",
  bps: "bps",
  basis: "bps",
  billion: "billion",
  billions: "billion",
  bn: "billion",
  million: "million",
  millions: "million",
  mn: "million",
  thousand: "thousand",
  thousands: "thousand",
  k: "thousand",
  trillion: "trillion",
  trillions: "trillion",
  hundred: "hundred",
  hundreds: "hundred",
  x: "x",
  times: "x",
  fold: "x",
  dollar: "usd",
  dollars: "usd",
  usd: "usd",
  buck: "usd",
  bucks: "usd",
  euro: "eur",
  euros: "eur",
  eur: "eur",
  pound: "gbp",
  pounds: "gbp",
  gbp: "gbp",
  cent: "cents",
  cents: "cents",
  point: "points",
  points: "points",
};

/** Function words between a number and the noun it actually quantifies. */
const NUMERIC_WINDOW_SKIP: ReadonlySet<string> = new Set([
  "of", "the", "a", "an", "its", "it", "their", "his", "her", "our", "my", "your",
  "all", "those", "these", "that", "this", "there", "more", "than", "about", "over",
  "under", "nearly", "roughly", "around", "almost", "just", "only", "and", "or",
  "in", "on", "at", "to", "for", "from", "by", "with", "was", "were", "is", "are",
  "has", "have", "had", "been", "be", "now", "already", "still", "even", "some",
  "every", "each", "up", "out", "as", "so", "who", "which", "when", "while",
]);

/** Concrete topic objects that turn an otherwise ordinary cardinal into a
 * factual count. Keep this shared with the direct-object matcher below: a
 * receipted `12 tokens` must never authorize an authored `12 lawsuits`, even
 * when both sentences happen to mention the same company or event. */
const FACTUAL_COUNT_NOUNS: ReadonlySet<string> = new Set([
  "act", "app", "business", "busines", "businesse", "candidate", "chatbot", "company", "companie", "customer",
  "deepfake", "employee", "enterprise", "executive", "interview", "job", "lab",
  "label", "law", "lawsuit", "model", "obligation", "organization", "person", "people",
  "platform", "recruiter", "report", "revenue", "rule", "study", "survey", "token", "tool", "user", "wallet", "worker",
]);

/** Word-numbers a writer reaches for when inventing a statistic. Deliberately
 * small — this is a claim detector, not a general number parser. */
const WORD_NUMBER_VALUES: Readonly<Record<string, string>> = {
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
  seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
  thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17",
  eighteen: "18", nineteen: "19", twenty: "20", thirty: "30", forty: "40",
  fourty: "40", fifty: "50", sixty: "60", seventy: "70", eighty: "80",
  ninety: "90", hundred: "100", thousand: "1000", million: "1000000",
  billion: "1000000000", trillion: "1000000000000", dozen: "12",
};

const FRACTION_DENOMINATORS: Readonly<Record<string, number>> = {
  half: 2, halves: 2, third: 3, thirds: 3,
  quarter: 4, quarters: 4, fifth: 5, fifths: 5,
  tenth: 10, tenths: 10,
};

const MULTIPLIER_VALUES: Readonly<Record<string, string>> = {
  double: "2", doubles: "2", doubled: "2", doubling: "2", twice: "2",
  triple: "3", triples: "3", tripled: "3", tripling: "3",
  quadruple: "4", quadruples: "4", quadrupled: "4",
  tenfold: "10", hundredfold: "100",
};

const WORD_NUMBER_SOURCE = Object.keys(WORD_NUMBER_VALUES).join("|");
const ORDINAL_WORD_VALUES: Readonly<Record<string, string>> = {
  first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6",
  seventh: "7", eighth: "8", ninth: "9", tenth: "10", eleventh: "11", twelfth: "12",
  thirteenth: "13", fourteenth: "14", fifteenth: "15", sixteenth: "16",
  seventeenth: "17", eighteenth: "18", nineteenth: "19", twentieth: "20",
};
const ORDINAL_WORD_SOURCE = Object.keys(ORDINAL_WORD_VALUES).join("|");
const MAGNITUDE_SOURCE = Object.keys(NUMERIC_MAGNITUDES).join("|");
const DECIMAL_DIGIT_WORD_SOURCE = "zero|one|two|three|four|five|six|seven|eight|nine";
const WORD_NUMBER_PHRASE_SOURCE =
  `(?:${WORD_NUMBER_SOURCE})(?:\\s+(?:and\\s+)?(?:${WORD_NUMBER_SOURCE})){0,7}`;

/** `<word-number> out of <word-number|digits>` — "nine out of ten". */
const SPELLED_RATIO = new RegExp(
  `\\b(${WORD_NUMBER_PHRASE_SOURCE})\\s+(?:out\\s+of|in|of|per)\\s+(?:a\\s+|every\\s+)?(${WORD_NUMBER_PHRASE_SOURCE}|\\d[\\d,]*)\\b`,
  "gi",
);
/** `half of all`, `two thirds of the` — proportion framing. */
const SPELLED_FRACTION = new RegExp(
  `\\b(?:(a|${WORD_NUMBER_PHRASE_SOURCE})\\s+)?(${Object.keys(FRACTION_DENOMINATORS).join("|")})\\s+of\\b`,
  "gi",
);
/** `double your money`, `twice as many`, `tripled` — multiplier framing. */
const SPELLED_MULTIPLIER = new RegExp(
  `\\b(${Object.keys(MULTIPLIER_VALUES).join("|")})\\b`,
  "gi",
);
/** `forty percent`, `nine billion dollars` — spelled number + magnitude. */
const SPELLED_MAGNITUDE = new RegExp(
  `\\b(${WORD_NUMBER_PHRASE_SOURCE})\\s+(${MAGNITUDE_SOURCE})\\b`,
  "gi",
);
/** `twenty-six point seven percent` — a decimal written entirely in words.
 * This must be recognized before SPELLED_MAGNITUDE, otherwise that older
 * matcher splits it into the fabricated pair `26 points` + `7 percent`. */
const SPELLED_DECIMAL_MAGNITUDE = new RegExp(
  `\\b(${WORD_NUMBER_PHRASE_SOURCE})\\s+point\\s+(${DECIMAL_DIGIT_WORD_SOURCE}(?:\\s+(?:${DECIMAL_DIGIT_WORD_SOURCE})){0,5})\\s+(${MAGNITUDE_SOURCE})(?:\\s+(${MAGNITUDE_SOURCE}))?\\b`,
  "gi",
);

type NumericClaim = {
  /** Normalized digits. */
  value: string;
  /** "" when the number carries no magnitude/unit word. */
  magnitude: string;
  /** Whether FACTS stated this as exact, approximate, or a bound. Dropping
   * "nearly" from "nearly 1,200" fabricates an exact count even though the
   * digits are unchanged. */
  qualifier: "exact" | "approximate" | "nearly" | "lower_bound" | "upper_bound";
  /** Direction is material for market percentages: a receipted -26.7% drop
   * must never authorize a +26.7% rise or a directionless "26.7% move". */
  direction: "negative" | "positive" | "neutral";
  /** Nearby stemmed content tokens describing what the number quantifies. */
  nouns: readonly string[];
  /** A concrete count object immediately after the number, when present. This
   * is deliberately narrower than `nouns`: broad context may cross a receipt
   * sentence, but an explicit `12 lawsuits` cannot borrow `tokens` from it. */
  countedNouns: readonly string[];
  /** Human-readable form for the error message. */
  label: string;
};

function numericQualifierAt(
  text: string,
  start: number,
): NumericClaim["qualifier"] {
  const prefix = text.slice(Math.max(0, start - 32), start).toLowerCase();
  if (/(?:more\s+than|over|above|at\s+least)\s*$/.test(prefix)) return "lower_bound";
  if (/(?:less\s+than|under|below|at\s+most)\s*$/.test(prefix)) return "upper_bound";
  if (/(?:nearly|almost)\s*$/.test(prefix)) return "nearly";
  if (/(?:about|roughly|around|approximately|approx\.?)\s*$/.test(prefix)) return "approximate";
  return "exact";
}

function numericDirectionAt(
  text: string,
  start: number,
): NumericClaim["direction"] {
  const prefix = text.slice(Math.max(0, start - 56), start).toLowerCase();
  const suffix = text.slice(start, start + 56).toLowerCase();
  if (/-\s*$/.test(prefix)) return "negative";
  if (/\+\s*$/.test(prefix)) return "positive";
  if (/\b(?:down|drop(?:ped|s|ping)?|fell|fallen|falling|declin(?:e|ed|es|ing)|lost|loss|tank(?:ed|s|ing)?|crash(?:ed|es|ing)?|slid|slump(?:ed|s|ing)?|plung(?:e|ed|es|ing))\b[^.!?]{0,28}$/.test(prefix) ||
      /^\s*(?:percent\s+)?(?:drop|decline|loss|fall|crash|slump|plunge)\b/.test(suffix.replace(/^\d[\d,.]*/, ""))) {
    return "negative";
  }
  if (/\b(?:up|rose|risen|rising|rise|gain(?:ed|s|ing)?|jump(?:ed|s|ing)?|surg(?:e|ed|es|ing)|rall(?:y|ied|ies|ying)|climb(?:ed|s|ing)?|pump(?:ed|s|ing)?)\b[^.!?]{0,28}$/.test(prefix) ||
      /^\s*(?:percent\s+)?(?:rise|gain|jump|surge|rally|climb|pump)\b/.test(suffix.replace(/^\d[\d,.]*/, ""))) {
    return "positive";
  }
  return "neutral";
}

function stemToken(token: string): string {
  const lowered = token.toLowerCase().replace(/['’]s$/, "");
  return lowered.length > 3 && lowered.endsWith("s") && !lowered.endsWith("ss")
    ? lowered.slice(0, -1)
    : lowered;
}

/** Content tokens around a numeric phrase. Writers naturally move the counted
 * object across the number ("wallets lost $70m" -> "$70m drained from
 * wallets"), so looking only to the right creates false re-attachment errors.
 * Keep both windows small so an unrelated noun elsewhere in the line cannot
 * authorize a fabricated statistic. */
function forwardQuantifiedTokens(
  text: string,
  offset: number,
  skipNumericWords = false,
): string[] {
  const nouns: string[] = [];
  let tail = text.slice(offset, offset + 90);
  // Keep attachment context inside the current card field. A single receipt
  // often carries the subject in one sentence and follows with "That's up
  // 107 percent" in the next, so punctuation cannot be an object boundary.
  // Newlines are safe because editorial fields and separate FACTS are joined
  // with newlines before validation.
  const fieldBoundary = tail.indexOf("\n");
  if (fieldBoundary >= 0) tail = tail.slice(0, fieldBoundary);
  for (const match of tail.matchAll(/[A-Za-z][A-Za-z'’]*/g)) {
    const stem = stemToken(match[0]);
    if (NUMERIC_WINDOW_SKIP.has(stem) || NUMERIC_WINDOW_SKIP.has(match[0].toLowerCase())) continue;
    if (skipNumericWords && (WORD_NUMBER_VALUES[stem] !== undefined || NUMERIC_MAGNITUDES[stem] !== undefined)) continue;
    nouns.push(stem);
    if (nouns.length >= 3) break;
  }
  return nouns;
}

function forwardMagnitudeTokens(text: string, offset: number): string[] {
  let tail = text.slice(offset, offset + 90);
  const sentenceBoundary = tail.search(/[.!?\n]/u);
  if (sentenceBoundary >= 0) tail = tail.slice(0, sentenceBoundary);
  // A neighbouring claim must not donate its unit to the current number. In
  // "$6.7 billion, jumping 107 percent" the first signature is USD+billion,
  // never USD+billion+percent.
  const nextNumericClaim = tail.search(/(?:[$€£]\s*)?\d[\d,]*(?:\.\d+)?/u);
  if (nextNumericClaim >= 0) tail = tail.slice(0, nextNumericClaim);
  return forwardQuantifiedTokens(tail, 0, false);
}

function quantifiedTokens(
  text: string,
  start: number,
  end = start,
  subjectLookbackTokens = 3,
): string[] {
  const before: string[] = [];
  // Receipts often put the subject in the preceding sentence, then interpose a
  // comparison (`up from $5.8 billion in Q1`) before the reported percentage.
  // Retain enough source text to reach that subject; the token-count slice
  // below remains the actual authorization boundary for authored scripts.
  let head = text.slice(Math.max(0, start - 240), start);
  const fieldBoundary = head.lastIndexOf("\n");
  if (fieldBoundary >= 0) head = head.slice(fieldBoundary + 1);
  for (const match of head.matchAll(/[A-Za-z][A-Za-z'’]*/g)) {
    const stem = stemToken(match[0]);
    if (NUMERIC_WINDOW_SKIP.has(stem) || NUMERIC_WINDOW_SKIP.has(match[0].toLowerCase())) continue;
    if (WORD_NUMBER_VALUES[stem] !== undefined || NUMERIC_MAGNITUDES[stem] !== undefined) continue;
    before.push(stem);
  }
  const nouns: string[] = [];
  for (const noun of before.slice(-subjectLookbackTokens)) {
    if (!nouns.includes(noun)) nouns.push(noun);
  }
  const nounLimit = Math.max(6, subjectLookbackTokens + 3);
  for (const stem of forwardQuantifiedTokens(text, end, true)) {
    if (!nouns.includes(stem)) nouns.push(stem);
    if (nouns.length >= nounLimit) break;
  }
  return nouns;
}

function directCountedNouns(text: string, offset: number): string[] {
  let tail = text.slice(offset, offset + 72);
  const boundary = tail.search(/[.!?;:\n]/u);
  if (boundary >= 0) tail = tail.slice(0, boundary);
  const nextNumericClaim = tail.search(/(?:[$€£]\s*)?\d[\d,]*(?:\.\d+)?/u);
  if (nextNumericClaim >= 0) tail = tail.slice(0, nextNumericClaim);
  const nouns: string[] = [];
  for (const match of tail.matchAll(/[A-Za-z][A-Za-z'’]*/g)) {
    const lowered = match[0].toLowerCase();
    const stem = stemToken(match[0]);
    if (NUMERIC_WINDOW_SKIP.has(stem) || NUMERIC_WINDOW_SKIP.has(lowered)) continue;
    if (WORD_NUMBER_VALUES[stem] !== undefined || NUMERIC_MAGNITUDES[stem] !== undefined) continue;
    if (!FACTUAL_COUNT_NOUNS.has(stem)) continue;
    if (!nouns.includes(stem)) nouns.push(stem);
    if (nouns.length >= 2) break;
  }
  return nouns;
}

function numberWordsValue(raw: string): string | undefined {
  const words = raw.toLowerCase().trim().split(/\s+/).filter((word) => word !== "and");
  if (words.length === 0) return undefined;
  let total = 0;
  let current = 0;
  for (const word of words) {
    if (word === "a") {
      current += 1;
      continue;
    }
    const mapped = WORD_NUMBER_VALUES[word];
    if (mapped === undefined) return undefined;
    const value = Number(mapped);
    if (word === "hundred") {
      current = Math.max(1, current) * 100;
    } else if (word === "thousand" || word === "million" || word === "billion" || word === "trillion") {
      total += Math.max(1, current) * value;
      current = 0;
    } else {
      current += value;
    }
  }
  return normalizedNumberValue(String(total + current));
}

const CURRENCY_SYMBOL_UNIT: Readonly<Record<string, string>> = {
  "$": "usd",
  "€": "eur",
  "£": "gbp",
};

/** A number may carry more than one semantic unit: `$12 million` is both USD
 * and million-scale. Preserve the complete sorted signature so neither a
 * currency swap nor a percent/percentage-point swap can collapse to equality. */
function unitSignatureOf(nouns: readonly string[], currencySymbol = ""): string {
  const units = new Set<string>();
  const symbolUnit = CURRENCY_SYMBOL_UNIT[currencySymbol];
  if (symbolUnit) units.add(symbolUnit);
  for (let index = 0; index < nouns.length; index += 1) {
    const noun = nouns[index]!;
    const next = nouns[index + 1];
    if (noun === "percentage" && (next === "point" || next === "points")) {
      units.add("percentage_points");
      index += 1;
      continue;
    }
    if (noun === "basis" && (next === "point" || next === "points")) {
      units.add("bps");
      index += 1;
      continue;
    }
    const unit = NUMERIC_MAGNITUDES[noun];
    if (unit) units.add(unit);
  }
  return [...units].sort().join("+");
}

/** Every numeric claim in a text: digit-written and the claim-shaped
 * spelled-out forms ("nine out of ten", "half of all", "double"). Plain scene
 * counts ("four screenshots", "forty pages") are deliberately NOT claims — the
 * rail exists to stop invented statistics, not to ban ordinary speech. */
function numericClaims(
  text: string,
  options: { subjectLookbackTokens?: number } = {},
): NumericClaim[] {
  const normalized = text
    .normalize("NFKC")
    .replace(ZERO_WIDTH_MARKS, "")
    .replace(/[\u2010-\u2015]+/g, " ")
    .replace(/(?<=[A-Za-z])-(?=[A-Za-z])/g, " ")
    .replace(/\bper\s+cent\b/gi, "percent")
    .replace(/%/g, " percent ");
  const claims: NumericClaim[] = [];
  const spelledDecimalRanges: Array<{ start: number; end: number }> = [];
  for (const match of normalized.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const nouns = quantifiedTokens(normalized, start, end, options.subjectLookbackTokens ?? 3);
    const currencySymbol = /([$€£])\s*$/.exec(
      normalized.slice(Math.max(0, start - 3), start),
    )?.[1] ?? "";
    const value = normalizedNumberValue(match[0]);
    const magnitude = unitSignatureOf(forwardMagnitudeTokens(normalized, end), currencySymbol);
    claims.push({
      value,
      magnitude,
      qualifier: numericQualifierAt(normalized, start),
      direction: numericDirectionAt(normalized, start),
      nouns,
      countedNouns: directCountedNouns(normalized, end),
      label: magnitude ? `${value} ${magnitude}` : value,
    });
  }
  const pushSpelled = (
    value: string,
    magnitudeTokens: string | readonly string[],
    start: number,
    end: number,
    label: string,
  ) => {
    const nouns = quantifiedTokens(normalized, start, end, options.subjectLookbackTokens ?? 3);
    const tokens = typeof magnitudeTokens === "string"
      ? (magnitudeTokens ? [magnitudeTokens] : [])
      : [...magnitudeTokens];
    // SPELLED_MAGNITUDE already captures the complete adjacent unit phrase
    // (for example `seventy million bucks`). Looking farther right can steal a
    // unit from the next numeric claim (`... nearly twelve hundred wallets`).
    const resolved = unitSignatureOf(tokens);
    claims.push({
      value,
      magnitude: resolved,
      qualifier: numericQualifierAt(normalized, start),
      direction: numericDirectionAt(normalized, start),
      nouns,
      countedNouns: directCountedNouns(normalized, end),
      label,
    });
  };
  for (const match of normalized.matchAll(SPELLED_DECIMAL_MAGNITUDE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const integer = numberWordsValue(match[1]!);
    const fractional = match[2]!
      .toLowerCase()
      .split(/\s+/)
      .map((word) => WORD_NUMBER_VALUES[word])
      .join("");
    if (!integer || !/^\d{1,6}$/.test(fractional)) continue;
    const value = normalizedNumberValue(`${integer}.${fractional}`);
    const magnitudeTokens = [match[3]!, match[4]].filter(
      (token): token is string => Boolean(token),
    );
    pushSpelled(
      value,
      magnitudeTokens,
      start,
      end,
      `${match[0]} (${value} ${unitSignatureOf(magnitudeTokens)})`,
    );
    spelledDecimalRanges.push({ start, end });
  }
  for (const match of normalized.matchAll(SPELLED_RATIO)) {
    const end = (match.index ?? 0) + match[0].length;
    const left = numberWordsValue(match[1]!);
    const right = /\d/.test(match[2]!)
      ? normalizedNumberValue(match[2]!)
      : numberWordsValue(match[2]!);
    if (left && right) {
      pushSpelled(`ratio:${left}/${right}`, "", match.index ?? 0, end, `${match[0]} (${left}/${right})`);
    }
  }
  for (const match of normalized.matchAll(SPELLED_FRACTION)) {
    const end = (match.index ?? 0) + match[0].length;
    const numerator = !match[1] || match[1].toLowerCase() === "a"
      ? "1"
      : numberWordsValue(match[1]);
    const denominator = FRACTION_DENOMINATORS[match[2]!.toLowerCase()];
    if (numerator && denominator) {
      pushSpelled(
        `fraction:${numerator}/${denominator}`,
        "",
        match.index ?? 0,
        end,
        `${match[0].trim()} (${numerator}/${denominator})`,
      );
    }
  }
  for (const match of normalized.matchAll(SPELLED_MULTIPLIER)) {
    const end = (match.index ?? 0) + match[0].length;
    pushSpelled(
      MULTIPLIER_VALUES[match[1]!.toLowerCase()]!,
      "x",
      match.index ?? 0,
      end,
      match[0].trim(),
    );
  }
  for (const match of normalized.matchAll(SPELLED_MAGNITUDE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (spelledDecimalRanges.some((range) => start < range.end && end > range.start)) continue;
    // "12 billion dollars": "billion" is the magnitude of a digit number the
    // loop above already claimed, not a spelled number of its own.
    if (/\d[\d,]*(?:\.\d+)?\s*$/.test(normalized.slice(Math.max(0, start - 24), start))) continue;
    // In ordinary speech "twelve hundred wallets" is the cardinal 1,200,
    // not the number 12 carrying a "hundred" unit. Currency forms such as
    // "twelve hundred dollars" are already consumed as one word-number phrase
    // followed by the real USD unit and therefore do not take this branch.
    if (match[2]!.toLowerCase() === "hundred") {
      const hundredsValue = numberWordsValue(`${match[1]} hundred`);
      if (hundredsValue) {
        pushSpelled(hundredsValue, "", start, end, `${match[0]} (${hundredsValue})`);
      }
      continue;
    }
    const phraseWords = match[1]!.toLowerCase().split(/\s+/);
    const trailingScale = phraseWords.at(-1);
    const splitScale = trailingScale && /^(?:thousand|million|billion|trillion)$/.test(trailingScale)
      ? trailingScale
      : undefined;
    const value = numberWordsValue(
      splitScale ? phraseWords.slice(0, -1).join(" ") : match[1]!,
    );
    const magnitude = NUMERIC_MAGNITUDES[match[2]!.toLowerCase()]!;
    if (value) {
      pushSpelled(
        value,
        splitScale ? [splitScale, match[2]!.toLowerCase()] : match[2]!.toLowerCase(),
        start,
        end,
        `${match[1]} ${match[2]} (${value} ${magnitude})`,
      );
    }
  }
  return claims;
}

/**
 * Deterministic second factual rail after the writer. The distiller already
 * proves its brief numbers against source receipts; this proves the paid
 * writer did not add a new number — or silently re-unit an allowed one — while
 * turning that brief into dialogue. Semantic/named-event fidelity remains
 * Luna's job, but fabricated numeric detail cannot ship even if the reviewer is
 * unavailable.
 *
 * A spoken numeric claim must match a FACTS claim on the number AND on what
 * the number counts. Three separate ways to fail:
 *   1. the number itself is absent from FACTS ("73 percent" vs "40 percent");
 *   2. the number is present but re-magnituded ("12 percent" -> "12 billion");
 *   3. the number and magnitude are present but attached to a different thing
 *      ("300 workers" -> "300 lawsuits").
 * Spelled-out claim shapes ("nine out of ten", "half of all", "double") are
 * digitized through a small lexicon and judged the same way, so a script with
 * zero digits is no longer vacuously valid.
 *
 * False positives are acceptable here (the writer retries on the next attempt);
 * false negatives ship a fabricated statistic, so ties go to rejection.
 */
export function validateTopicBoundScriptFacts(
  script: string,
  factClaims: readonly string[],
  options: { forbidUnreceiptedPlainCounts?: boolean } = {},
): string[] {
  // Receipt excerpts commonly name the subject early, then state a number in
  // a follow-up clause or sentence ("revenue ... That's up 107 percent"). Give
  // FACTS a wider subject lookback while keeping the authored script's local
  // attachment window narrow, so a script cannot mention the right object far
  // away and then attach the allowed number to a different nearby object.
  const factNumerics = factClaims.flatMap((claim) =>
    numericClaims(claim, { subjectLookbackTokens: 14 })
  );
  const allowedValues = new Set(factNumerics.map((claim) => claim.value));
  const issues: string[] = [];
  if (options.forbidUnreceiptedPlainCounts) {
    const plainCountTokens = (text: string): Array<{ key: string; countedNouns: readonly string[] }> => {
      const normalized = text
        .normalize("NFKC")
        .replace(ZERO_WIDTH_MARKS, "")
        .replace(/[\u2010-\u2015-]+/g, " ");
      const tokens: Array<{ key: string; countedNouns: readonly string[] }> = [];
      for (const match of normalized.matchAll(/\b\d[\d,]*(?:\.\d+)?(?:st|nd|rd|th)?\b/gi)) {
        const raw = match[0].toLowerCase();
        const ordinal = /^(.*?)(st|nd|rd|th)$/.exec(raw);
        const end = (match.index ?? 0) + match[0].length;
        tokens.push({
          key: ordinal
            ? `ordinal:${normalizedNumberValue(ordinal[1])}`
            : `cardinal:${normalizedNumberValue(raw)}`,
          countedNouns: forwardQuantifiedTokens(normalized, end, true),
        });
      }
      const wordPattern = new RegExp(`\\b(${WORD_NUMBER_SOURCE}|${ORDINAL_WORD_SOURCE})\\b`, "gi");
      for (const match of normalized.matchAll(wordPattern)) {
        const word = match[1].toLowerCase();
        const start = match.index ?? 0;
        // "the second she asks" means "as soon as she asks", not an ordinal
        // or a fabricated scene count. Keep that idiom available while still
        // rejecting "my second interview" and "two seconds later".
        if (
          word === "second" &&
          /\bthe\s*$/i.test(normalized.slice(Math.max(0, start - 8), start)) &&
          /^\s+(?:i|you|he|she|we|they|it|someone|somebody|anyone|anybody)\b/i.test(
            normalized.slice(start + match[0].length),
          )
        ) {
          continue;
        }
        const ordinalValue = ORDINAL_WORD_VALUES[word];
        const end = start + match[0].length;
        tokens.push({
          key: ordinalValue
            ? `ordinal:${ordinalValue}`
            : `cardinal:${WORD_NUMBER_VALUES[word]}`,
          countedNouns: forwardQuantifiedTokens(normalized, end, true),
        });
      }
      return tokens;
    };
    const allowedCounts = new Set(factClaims.flatMap(plainCountTokens).map((token) => token.key));
    // With no receipted count, block simple word-counts only when they quantify
    // a real topic object. Bare cardinal one is grammatically equivalent to an
    // indefinite article ("a model") and does not create a metric; amounts,
    // ratios, multipliers, and digit claims still run through the richer
    // numeric rail below. Fictional Peter/Stewie texture ("my one bad idea",
    // "four tabs") must not deadlock an otherwise factual script either.
    const unreceiptedCounts = allowedCounts.size === 0
      ? [...new Set(plainCountTokens(script)
          .filter((token) => token.key !== "cardinal:1")
          .filter((token) => token.countedNouns.some((noun) => FACTUAL_COUNT_NOUNS.has(noun)))
          .map((token) => token.key))]
      : [];
    if (unreceiptedCounts.length > 0) {
      issues.push(
        `topic-bound Cluely script uses counts absent from its FACTS receipts: ${unreceiptedCounts.join(", ")}`,
      );
    }
  }
  const invented: string[] = [];
  const remagnituded: string[] = [];
  const requantified: string[] = [];
  const redirected: string[] = [];
  const misattached: string[] = [];
  for (const claim of numericClaims(script).filter((candidate) =>
    factNumerics.length > 0 ||
    Boolean(candidate.magnitude) ||
    /^(?:ratio:|fraction:)/.test(candidate.value) ||
    candidate.nouns.some((noun) => FACTUAL_COUNT_NOUNS.has(noun))
  )) {
    if (!allowedValues.has(claim.value)) {
      if (!invented.includes(claim.label)) invented.push(claim.label);
      continue;
    }
    const sameValue = factNumerics.filter((fact) => fact.value === claim.value);
    const sameMagnitude = sameValue.filter((fact) => fact.magnitude === claim.magnitude);
    if (sameMagnitude.length === 0) {
      const label = claim.magnitude ? claim.label : `${claim.value} (bare)`;
      if (!remagnituded.includes(label)) remagnituded.push(label);
      continue;
    }
    const sameQualifier = sameMagnitude.filter((fact) => fact.qualifier === claim.qualifier);
    if (sameQualifier.length === 0) {
      const label = claim.qualifier === "exact"
        ? `${claim.label} (exact)`
        : `${claim.label} (${claim.qualifier})`;
      if (!requantified.includes(label)) requantified.push(label);
      continue;
    }
    const directionSensitive = /(?:^|\+)percent(?:\+|$)|(?:^|\+)percentage_points(?:\+|$)|(?:^|\+)bps(?:\+|$)/.test(claim.magnitude);
    const sameDirection = directionSensitive
      ? sameQualifier.filter((fact) => fact.direction === claim.direction)
      : sameQualifier;
    if (sameDirection.length === 0) {
      const label = `${claim.label} (${claim.direction} direction)`;
      if (!redirected.includes(label)) redirected.push(label);
      continue;
    }
    const compatible = sameDirection.some((fact) => {
      const explicitCountConflict =
        claim.countedNouns.length > 0 &&
        fact.countedNouns.length > 0 &&
        !fact.countedNouns.some((noun) => claim.countedNouns.includes(noun));
      if (explicitCountConflict) return false;
      return claim.nouns.length === 0 ||
        fact.nouns.length === 0 ||
        fact.nouns.some((noun) => claim.nouns.includes(noun));
    });
    if (!compatible && !misattached.includes(claim.label)) misattached.push(claim.label);
  }
  if (invented.length > 0) {
    issues.push(`topic-bound script names numbers absent from its FACTS receipts: ${invented.join(", ")}`);
  }
  if (remagnituded.length > 0) {
    issues.push(
      `topic-bound script restates a FACTS number with a unit or magnitude the FACTS never used: ${remagnituded.join(", ")}`,
    );
  }
  if (requantified.length > 0) {
    issues.push(
      `topic-bound script drops or changes a FACTS numeric qualifier: ${requantified.join(", ")}`,
    );
  }
  if (redirected.length > 0) {
    issues.push(
      `topic-bound script drops or reverses a FACTS numeric direction: ${redirected.join(", ")}`,
    );
  }
  if (misattached.length > 0) {
    issues.push(
      `topic-bound script attaches a FACTS number to something the FACTS never counted: ${misattached.join(", ")}`,
    );
  }
  const factText = factClaims.join("\n");
  if (/\b(?:another|a|one)\s+step\s+toward(?:s)?\b[^.\n]{0,100}\bdecoupl/i.test(factText)) {
    const completedDecoupling = script.split(/\n+/).filter((line) => {
      if (/\bstep\s+toward(?:s)?\b/i.test(line)) return false;
      return /\bapps?\b[^.\n]{0,60}\bstop(?:s|ped)?\s+(?:being\s+)?(?:married|tied|locked|glued)\s+to\s+(?:one|a\s+single)\s+models?\b/i.test(line) ||
        /\bapps?\b[^.\n]{0,60}\b(?:is|are|becomes?|became|now)\s+(?:fully\s+)?(?:decoupled|independent|separated)\b/i.test(line) ||
        /\bapps?\b[^.\n]{0,60}\b(?:can|could|may|will)\s+(?:now\s+)?(?:swap|switch|hop|move)\b[^.\n]{0,30}\bmodels?\b/i.test(line) ||
        /\bapps?\b[^.\n]{0,60}\b(?:no\s+longer|doesn'?t|do\s+not)\b[^.\n]{0,40}\b(?:one|single)\b[^.\n]{0,15}\bmodels?\b/i.test(line) ||
        /\b(?:separate|decouple|untangle|pull)(?:s|d|ed|ing)?\s+(?:the\s+)?apps?\b[^.\n]{0,35}\bfrom\b[^.\n]{0,20}\bmodels?\b/i.test(line);
    });
    if (completedDecoupling.length > 0) {
      issues.push(
        "topic-bound script overstates a FACTS 'step toward decoupling' as completed app/model separation",
      );
    }
  }
  return issues;
}

function visibleTopicFactClaims(topic: TopicCard): string[] {
  return topic.facts
    .slice(0, TOPIC_BRIEF_MAX_FACTS)
    .map((fact) => typeof fact.excerpt === "string" && fact.excerpt.trim()
      ? `${fact.claim} SOURCE EXCERPT: ${fact.excerpt}`
      : fact.claim)
    .map((text) => text.normalize("NFKC").replace(/\s+/g, " ").trim());
}

/**
 * The distiller's editorial fields are suggestions, not authority. Quarantine
 * a topic before authoring when its headline/seed/comedy/mechanism/closer
 * already changes a receipted number, unit, qualifier, direction, or counted
 * object. Comedy is not factual authority, but the deterministic fact rail
 * still evaluates the final spoken joke; an unsafe numeric inversion in the
 * card otherwise makes every paid rewrite unwritable.
 * Otherwise the writer receives mutually exclusive instructions (for example
 * a headline saying "tripled" while FACTS say "more than three times") and
 * every bounded retry is guaranteed to fail the deterministic fact rail.
 */
export function topicEditorialNumericIssues(topic: TopicCard): string[] {
  const issues = validateTopicBoundScriptFacts(
    [topic.headline, topic.curiosity_seed, topic.comedy_axis, topic.mechanism, topic.closer].join("\n"),
    visibleTopicFactClaims(topic),
  );
  const comedy = topic.comedy_axis.normalize("NFKC").replace(/\s+/g, " ").trim();
  const facts = visibleTopicFactClaims(topic).join(" ");
  // A character-owned misunderstanding is still spoken copy. If the card
  // itself asks the writer to turn a consolidation into a free-share or
  // buy-N-for-one offer, the unchanged profit and number/object rails will
  // correctly reject every candidate. Quarantine that unwritable editorial
  // seed before any provider call unless the literal FACTS authorize it.
  const promotionalRatioInversion = /\b(?:free\s+(?:money|shares?|tokens?)|(?:shares?|tokens?)\s+for\s+(?:the\s+)?price\s+of\s+(?:one|1)|buy\s+(?:one|1)\s+get\s+\w+\s+free)\b/i;
  if (promotionalRatioInversion.test(comedy) && !promotionalRatioInversion.test(facts)) {
    issues.push(
      "topic-card comedy axis invents a free-share or price-of-one promotional ratio absent from FACTS",
    );
  }
  return issues;
}

/** Read the freshest valid card: today's UTC file, then yesterday's (an
 * evening harvest is still inside the 36h window). Missing, oversized,
 * unparseable, schema-invalid, company-mismatched, stale, or empty cards all
 * yield null (design L1: invalid = missing). */
export async function loadFreshExclusiveTopicCardFile(
  companyId: string,
  nowMs = Date.now(),
): Promise<TopicCardFile | null> {
  if (!isTopicCompanyId(companyId)) return null;
  for (const dayOffset of [0, 1]) {
    const cardPath = topicCardFilePath(
      companyId,
      utcDateKey(new Date(nowMs - dayOffset * 24 * 60 * 60 * 1000)),
    );
    let raw: string;
    try {
      raw = await readFile(cardPath, "utf8");
    } catch {
      continue;
    }
    if (raw.length === 0 || raw.length > TOPIC_CARD_MAX_BYTES) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (validateTopicCardFile(parsed).length > 0) continue;
    const file = parsed as TopicCardFile;
    if (file.companyId !== companyId || file.topics.length === 0) continue;
    const ageMs = nowMs - Date.parse(file.harvestedAt);
    if (ageMs < 0 || ageMs > TOPIC_CARD_MAX_AGE_MS) continue;
    return file;
  }
  return null;
}

function integrationStyleGuidance(companyId: string, style: IntegrationStyle): string {
  switch (style) {
    case "receipt":
      return companyId === "dapital"
        ? "the reported market post is the receipt for the story; after the problem is clear, the fixed canonical brand line lands as how the speaker keeps those market posts together while comparing them. Add no capability beyond the canonical line."
        : "show the original report as the receipt for the story; after the mechanism is clear, the fixed canonical brand line lands only as how the speaker keeps that relevant context organized while answering in a live conversation. Cluely is not the news source. Add no capability beyond the canonical line.";
    case "cameo":
      return companyId === "dapital"
        ? "the fixed canonical brand line appears as a natural aside while the characters compare market posts inside the same argument, not as a pitch. Add no capability beyond the canonical line."
        : "the fixed canonical brand line appears as a natural aside while the characters discuss the report in a meeting, interview, or call, not as a pitch. Add no capability beyond the canonical line.";
    case "punchline":
      return "keep the argument completely product-free until the fixed canonical brand line lands late as the scene's punchline. Add no capability beyond that exact canonical line.";
    case "none":
      return "this is a genuinely editorial, zero-ad script: never mention the brand or product, never use a comment/download CTA, and use all twelve turns for the event, mechanism, jokes, and side-taking ending.";
  }
}

/** Golden-bound scripts under the flag keep their golden brief and gain one
 * labeled line so the writer adapts the product-role voice to the drawn
 * integration style (§5). */
export function exclusiveGoldenBriefWithIntegrationStyle(
  brief: string,
  style: IntegrationStyle,
  companyId = "dapital",
): string {
  return `${brief}\nPRODUCT INTEGRATION STYLE (${style}): ${integrationStyleGuidance(companyId, style)}`;
}

/** Topic briefs keep the golden labeled-line shape (`Gxx: SCRIPT THESIS` /
 * `EXPLANATORY ANGLE` / `PRODUCT ROLE ...`) so formatInventoryAngleAssignment,
 * the `^G\d{2}$` binding regexes, and the writer's system prompt work
 * unchanged (§3). Throws when a card field is not prompt-safe; the caller
 * demotes that number to its golden brief. */
export function buildExclusiveTopicAssignmentBrief(params: {
  referenceId: string;
  topic: TopicCard;
  integrationStyle: IntegrationStyle;
  companyId?: string;
}): string {
  const { topic } = params;
  const headline = topicPromptText(topic.headline, 220, "headline");
  const curiositySeed = topicPromptText(topic.curiosity_seed, 220, "curiosity_seed");
  const comedyAxis = topicPromptText(topic.comedy_axis, 300, "comedy_axis");
  const mechanism = topicPromptText(topic.mechanism, 400, "mechanism");
  const closer = topicPromptText(topic.closer, 300, "closer");
  const receipted = topicReceiptIds(topic).length > 0;
  const visibleFacts = topic.facts.slice(0, TOPIC_BRIEF_MAX_FACTS);
  const hasNumericFact = visibleFacts.some((fact) =>
    /\d/u.test(`${fact.claim} ${fact.excerpt ?? ""}`),
  );
  const factLines = visibleFacts.map((fact) => {
    const claim = topicPromptText(fact.claim, 300, `facts.${fact.fact_id}.claim`);
    const excerpt = typeof fact.excerpt === "string" && fact.excerpt.trim()
      ? topicPromptText(fact.excerpt, 500, `facts.${fact.fact_id}.excerpt`)
      : "";
    const factId = topicPromptText(fact.fact_id, 64, "fact_id");
    const authority = excerpt ? `${claim} SOURCE EXCERPT: ${excerpt}` : claim;
    return receipted ? `- ${authority} [receipt:${factId}]` : `- ${authority}`;
  });
  return [
    `${params.referenceId}: SCRIPT THESIS — ${headline} ${hasNumericFact
      ? `Open line 1 directly on this concrete number or paradox: ${curiositySeed}`
      : `FACTUAL HOOK PAIR: line 1 must state the exact supported event cleanly; line 2 must immediately turn that same event into an event-specific Peter/Stewie misunderstanding. Do not invent a number, leak, ban, consequence, or stronger rule merely to force line 1 into a numeric or standalone-paradox hook. Supported setup: ${curiositySeed}`}`,
    `EXPLANATORY ANGLE: explain exactly one mechanism concretely enough that a viewer could repeat it to a friend: ${mechanism}`,
    `COMEDY AXIS: every joke must be ON this actual event — ${comedyAxis} A generic bit that could attach to any topic is a failure. This is an editorial comedy seed, not factual authority: any object or misunderstanding named here may belong only to Peter, Stewie, I, or you inside an unmistakable hypothetical. It never authorizes an invented venue, official, institution, third party, enforcement action, or consequence.`,
    `CLOSER: ${params.integrationStyle === "none" ? "the final turn" : "the last pre-CTA beat"} must take a side or pose a two-sided question that provokes replies: ${closer} Preserve every mechanism qualifier from FACTS; never turn a narrow failure (for example weak seed generation) into a category-wide claim (for example all seeds or all cold wallets are unsafe).`,
    `PRODUCT ROLE IN THIS STORY (${params.integrationStyle} integration): ${integrationStyleGuidance(params.companyId ?? "dapital", params.integrationStyle)}`,
    ...((params.companyId ?? "dapital") === "cluely"
      ? [params.integrationStyle === "none"
          ? "CLUELY TOPIC SCENE OVERRIDE: this is an editorial zero-ad script. Peter and Stewie may discuss the documented event directly; do not invent an interview, meeting, or call merely to satisfy the evergreen Cluely grammar. Keep every joke and all twelve turns on the event and its mechanism."
          : "CLUELY LIVE-SCENE FIT: make the documented event the exact question Stewie is being asked right now inside one active interview, meeting, negotiation, or call. Turn 1 must plainly say that the other person just asked about the documented event, or give Stewie's direct answer while naming that event; the live question may not be implied. Turn 1 may be a clean, sharp factual setup when turn 2 immediately supplies the savage scroll-stopper. Turn 2 must directly roast words or reasoning actually present in turn 1, aimed at Stewie's answer, panic, or reasoning — never invent a comparison Stewie did not make, and never target the real people in the report. Do not invent a favor, payment, invitation term, venue, motive, relationship, or conduct for an event participant merely to make the roast dirtier. By turn 8, explain one cause-to-reaction chain before the product appears, but keep factual assertions inside FACTS: treat the card's mechanism/comedy/closer as an editorial lens and put any extra interpretation explicitly in Peter's or Stewie's opinion, not as reported reality. When FACTS contain no number, use no digits, spelled-out counts, ordinals, or personal scene counts. Turn 9 stays the fixed canonical brand bridge; turns 10-11 show Stewie using the surfaced context to finish that same live answer, without adding another product capability or external fact. Do not write a postmortem about yesterday's interview, generic composure advice, or a separate workplace story." ]
      : []),
    ...((params.companyId ?? "dapital") === "dapital"
      ? [params.integrationStyle === "none"
          ? "DAPITAL TOPIC INFORMATION LAYOUT: turn 1 is the exact FACTS opener; turns 2-8 are one escalating, unmistakably Peter/Stewie-owned hypothetical comedy bit and add no real-world detail; turn 9 is the only literal mechanism explanation; turns 10-11 are character-only punchlines; turn 12 is the two-sided editorial question. Hypotheticals must say I'd, imagine if, or if Peter tried. Do not invent a post, screenshot, translation, chat, customs scene, source chain, market reaction, or event consequence."
          : "DAPITAL TOPIC INFORMATION LAYOUT: turn 1 is the exact FACTS opener; turns 2-7 are one escalating, unmistakably Peter/Stewie-owned hypothetical comedy bit and add no real-world detail; turn 8 is the only literal mechanism explanation; turn 9 is the fixed canonical Dapital bridge; turns 10-11 are character-only reactions or punchlines; turn 12 is the fixed canonical CTA. Hypotheticals must say I'd, imagine if, or if Peter tried. Do not invent a post, screenshot, translation, chat, customs scene, source chain, market reaction, or event consequence."
        ]
      : []),
    // Both grades now authorize the literal fact. The old narrative-grade line
    // told the writer NOT to state numbers, dates, or named sources, which
    // contradicted the SCRIPT THESIS's own "open on this concrete number"
    // instruction and made a real news script impossible to write.
    `FACTS — every number, date, or named event spoken in the dialogue must come from this list, and everything in it may be stated literally, including the real company or person the story is about; never invent, round, or extend a stat. Copy numeric tokens with their original digits and punctuation (for example 288% and $2.03 billion) instead of spelling them out in words; this prevents TTS-style paraphrases from changing a value. Preserve the complete unit when restating one: $70 million must stay "$70 million," never bare "70 million" or "seventy million"; likewise never drop percent, basis points, wallet/user counts, or another stated unit. Preserve numeric qualifiers too: "nearly 1,200" may become "almost 1,200," never exact "1,200"; "more than" may become "over," never exact:\n${factLines.join("\n")}`,
    "NUMERIC TOKEN BOUNDARY: a digit embedded in one authorized amount never authorizes that digit by itself or in a new amount. For example, $5.8 billion does not authorize 5, $5 billion, five years, five consoles, or any other standalone five. Use no number, ordinal, rank, duration, or count merely as comedy texture. Before returning the script, scan every digit and number word and delete it unless the exact complete claim appears in this Gxx FACTS block.",
    "HARD FLOOR: no named-third-party attacks (report and joke about the EVENT, never call a real company or person a scam, fraud, or criminal), no guaranteed or promised outcomes, no trading/investment/career instructions, no stat absent from the FACTS list above, and no broader conclusion than the documented mechanism supports. Preserve event intensity: taking a backseat, slowing, or declining never authorizes dead, extinct, ended, eliminated, or replaced.",
  ].join("\n");
}

/**
 * The single flag-gated swap point used by generateCompanyScripts (§3). With
 * the flag off (or no assignments) it returns the caller's assignment array
 * object-identical with zero bindings. With the flag on it swaps the
 * deterministic topic share of briefs (round-robin over the card's topics),
 * draws an integration style for EVERY reserved number via the shared
 * selectIntegrationStyle seed, and never throws: any topic-path failure
 * demotes to the golden brief (§6).
 */
export async function applyExclusiveTopicCardAssignments(params: {
  companyId: string;
  assignments: readonly ExclusiveGoldenProductionAssignment[];
  nowMs?: number;
  /** Queue-owned UTC batch day. Supplying it keeps style selection stable
   * when a job created before midnight reaches the writer after midnight. */
  authoringDayKey?: string;
}): Promise<ExclusiveTopicAuthoring> {
  const { companyId, assignments } = params;
  if (!isTopicCardsEnabled() || assignments.length === 0) {
    return { assignments, bindings: new Map() };
  }
  try {
    const nowMs = params.nowMs ?? Date.now();
    const utcDayKey = /^\d{4}-\d{2}-\d{2}$/.test(params.authoringDayKey ?? "")
      ? params.authoringDayKey!
      : utcDateKey(new Date(nowMs));
    const card = await loadFreshExclusiveTopicCardFile(companyId, nowMs);
    if (!card) {
      console.warn(
        `[topic-cards:${companyId}] no fresh valid topic card; this batch uses 100% golden briefs`,
      );
    }
    const ratio = exclusiveNewsRatio(companyId);
    const usableTopics = card?.topics.filter((topic) => {
      const issues = topicEditorialNumericIssues(topic);
      if (issues.length > 0) {
        console.warn(
          `[topic-cards:${companyId}] quarantined ${topic.topic_id}: editorial numerics conflict with FACTS: ${issues.join(" | ")}`,
        );
        return false;
      }
      return true;
    }) ?? [];
    const bindings = new Map<number, ExclusiveTopicAssignmentBinding>();
    const mapped = assignments.map((assignment) => {
      const topicSlotRank = exclusiveTopicSlotRank(assignment.number, ratio);
      const topic = topicSlotRank !== undefined && usableTopics.length > 0
        ? usableTopics[topicSlotRank % usableTopics.length]
        : undefined;
      try {
        const resolvedWeights = resolveIntegrationStyleWeights({
          companyId,
          env: process.env,
          cardWeights: topic?.integration_style_weights,
        });
        // `receipt` explicitly promises that the original report is shown.
        // A text-only card has no honest proof asset to show, so never draw
        // that style for it. The other weights are re-normalized by the
        // deterministic selector; an all-receipt operator override degrades
        // to the zero-ad style instead of inventing a receipt.
        const compatibleWeights = topic && topicReceiptIds(topic).length === 0
          ? { ...resolvedWeights, receipt: 0 }
          : resolvedWeights;
        const integrationStyle = selectIntegrationStyle({
          companyId,
          scriptNumber: assignment.number,
          utcDayKey,
          weights: compatibleWeights,
        });
        if (!topic) {
          console.info(
            `[topic-cards:${companyId}] script #${assignment.number} selected golden_reference ` +
            `(reason=${card ? (usableTopics.length > 0 ? "outside-news-ratio" : "no-fact-consistent-topic") : "no-valid-card"}, style=${integrationStyle})`,
          );
          bindings.set(assignment.number, {
            integrationStyle,
            hookFamily: "golden_reference",
          });
          return {
            ...assignment,
            brief: exclusiveGoldenBriefWithIntegrationStyle(assignment.brief, integrationStyle, companyId),
          };
        }
        console.info(
          `[topic-cards:${companyId}] script #${assignment.number} bound ${topic.topic_id} ` +
          `(contract=${card?.semantic_fidelity_contract ?? "unknown"}, receipts=${topicReceiptIds(topic).length}, style=${integrationStyle})`,
        );
        const brief = buildExclusiveTopicAssignmentBrief({
          referenceId: assignment.referenceId,
          topic,
          integrationStyle,
          companyId,
        });
        // The brief/reviewer expose at most TOPIC_BRIEF_MAX_FACTS. Keep the
        // visual authority on that identical prefix so a sixth hidden receipt
        // cannot win semantic matching for text the writer never received.
        const receiptIds = topicReceiptIds(topic);
        const receipts = topicReceiptBindings(topic);
        bindings.set(assignment.number, {
          integrationStyle,
          hookFamily: "curiosity_gap",
          topic: {
            topicId: topic.topic_id,
            nicheFrame: topic.niche_frame,
            score: topic.score,
            receiptGrade: receiptIds.length > 0 ? "screenshot" : "text_only",
            receiptIds,
            receipts,
            openingClaim: topic.curiosity_seed.normalize("NFKC").replace(/\s+/g, " ").trim(),
            mechanismClaim: topic.mechanism.normalize("NFKC").replace(/\s+/g, " ").trim(),
            closingClaim: topic.closer.normalize("NFKC").replace(/\s+/g, " ").trim(),
            // Keep the deterministic numeric rail byte-for-byte scoped to the
            // claim + source excerpt shown in the writer's FACTS block. The
            // former claim-only binding rejected numbers the prompt explicitly
            // invited the writer to use from the excerpt.
            factClaims: visibleTopicFactClaims(topic),
          },
        });
        return { ...assignment, brief };
      } catch (error) {
        // Per-number demotion (§3, §6): keep the reserved slot renderable on
        // its untouched golden brief instead of failing the batch.
        console.warn(
          `[topic-cards:${companyId}] script #${assignment.number} demoted to its golden brief: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return assignment;
      }
    });
    return { assignments: mapped, bindings };
  } catch (error) {
    console.warn(
      `[topic-cards:${companyId}] topic authoring disabled for this batch: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { assignments, bindings: new Map() };
  }
}
