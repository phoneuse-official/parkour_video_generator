import type {
  BeatFunction,
  BeatSfxTrigger,
  BeatTimeline,
  BeatTimelineBeat,
  EvidenceCardType,
  EvidenceExpectation,
  FrameBroll,
  FrameCaptionGroup,
  FrameSegment,
  MainCompositionInputProps,
  MusicBed,
  SfxEvent,
  ViralQaReport,
} from "./types";
import { formatCaptionText, rebalanceReadableCaptionChunks } from "./captionPhraseGrouping";
import { isCallToActionText } from "./ctaText";
import { pickCluelyCta } from "./cluelyCta";
import { pickDapitalCta } from "./dapitalCta";

const DEFAULT_FPS = 30;
// Calibrated against the 12 top reference reels (1.7M-6.3M views): winners
// narrate at 140-165 WPM (median 157) — perceived speed comes from visual
// change rate, not speech rate. Operator feedback found the bottom of that
// band draggy, so we target the top of it. See
// research/tech-peter-instagram-30k/analysis/twelvelabs/av-recipe-findings.md.
const TARGET_WPM = 170;

/**
 * Companies whose renders run the beat pipeline. toFrameSegments must
 * pre-scale segment/word/broll timings by the same playback rate that
 * applyBeatTimelineToFrameProps later writes onto each segment, so both
 * sides read these shared helpers instead of hardcoding rates.
 */
type PlaybookRegistryGlobal = typeof globalThis & {
  __parkourforgePlaybookCompanyIds?: Set<string>;
};

/** Server-only brandPlaybook.ts registers loaded company ids here. This
 * module must stay CLIENT-SAFE (it is bundled into the Studio page via
 * toFrameSegments), so it can never require() the fs-backed loader — doing
 * so shipped a 500 on /studio. Server paths that must be authoritative
 * (beatRenderProps) additionally consult isPlaybookCompany directly. */
export function registerPlaybookCompanyIds(ids: Iterable<string>): void {
  const registry = (globalThis as PlaybookRegistryGlobal);
  registry.__parkourforgePlaybookCompanyIds ??= new Set<string>();
  for (const id of ids) {
    registry.__parkourforgePlaybookCompanyIds.add(id);
  }
}

export function isExclusiveBeatCompany(companyId: string | undefined): boolean {
  if (companyId === "dapital" || companyId === "cluely") {
    return true;
  }
  if (!companyId) {
    return false;
  }
  return (globalThis as PlaybookRegistryGlobal).__parkourforgePlaybookCompanyIds?.has(companyId) ?? false;
}

export function exclusiveBeatAudioPlaybackRate(
  speaker: string,
  rates?: Record<string, number>,
): number {
  // Peter carries longer explanation lines, so he runs faster; Stewie's
  // reactions need more articulation so punchline words do not smear.
  //
  // GenerateResponse carries the same playbook rates into toFrameSegments,
  // so segment duration, word frames, B-roll frames, Remotion playback, and
  // the ffmpeg mix all derive from one authority.
  const key = speaker.trim().toLowerCase();
  if (rates) {
    return rates[key] ?? rates.default ?? (key === "stewie" ? 1.1 : 1.18);
  }
  return key === "stewie" ? 1.1 : 1.18;
}

const MAX_BEAT_SEC = 4.0;
const MIN_BEAT_SEC = 1.35;
const DEFAULT_MUSIC_BED = "assets/music/selected-tracks/03-BOUNTYHUNTER-WOOPS-TECHNO-[yIZw-Tg5cFg].mp3";
const SFX_ASSETS: Record<SfxEvent["type"], string> = {
  card_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/01_tiny_accent_orig043.mp3",
  hit: "assets/sfx/kxKCRaAEwAY/01_impacts_landings/08_impact_landing_orig055.mp3",
  whoosh: "assets/sfx/kxKCRaAEwAY/02_whoosh_speed_transitions/03_whoosh_sweep_orig028.mp3",
  impact: "assets/sfx/kxKCRaAEwAY/06_cinematic_booms/02_cinematic_boom_orig033.mp3",
  cta_pop: "assets/sfx/kxKCRaAEwAY/04_ui_tiny_accents/03_tiny_accent_orig059.mp3",
  transition_pop: "assets/sfx/transition-pop.mp3",
};
const STOP_WORDS = new Set([
  "a",
  "about",
  "actually",
  "and",
  "are",
  "as",
  "at",
  "be",
  "being",
  "by",
  "for",
  "from",
  "got",
  "had",
  "has",
  "have",
  "i",
  "in",
  "is",
  "it",
  "its",
  "me",
  "my",
  "not",
  "of",
  "on",
  "or",
  "so",
  "that",
  "the",
  "then",
  "there",
  "this",
  "to",
  "was",
  "what",
  "when",
  "who",
  "why",
  "with",
  "you",
  "your",
]);

export const DAPITAL_LANGUAGE_ARBITRAGE_SCRIPT = [
  "Stewie: Ay yo, I spot a coin, I'm about to buy, and it already 5x'd. Every. Single. Time. Why am I this cooked?",
  "Peter: You're not cooked, you're just dead last in the info chain. You know how a coin actually blows up?",
  "Stewie: ...people tweet about it?",
  "Peter: Nah fr. It cooks first in Korean group chats, Chinese rooms, Vietnamese Telegrams. Those guys trade it, eat, THEN it gets translated to English.",
  "Stewie: So by the time it hits my timeline...",
  "Peter: The move's basically done, no cap. That lag is sometimes hours. The whole market's already had its fun and you're showing up to clean the sheets.",
  "Stewie: Bro I don't speak Korean. It's so over for me.",
  "Peter: That's literally what Dapital does. Pulls trading signals in every language, ranked by who's actually printing - not who's got clout. The fastest people behind the language wall? Now they're in your feed.",
  "Stewie: So it bumps me from last to first? Bet.",
  "Peter: Low-key yeah. Seeing it ain't a guaranteed W though - set your stops on leverage. But you're done being the exit liquidity everybody nuts on.",
].join(" ");

type SpeakerChunk = {
  speaker: string;
  text: string;
};

type CompileOptions = {
  appendCta?: boolean;
  ctaText?: string;
  startLineNumber?: number;
  /** Optional explicit context; when absent the compiler infers Dapital or
   * Cluely from the complete script before classifying individual beats. */
  companyId?: string;
  approvedCtaTokens?: readonly string[];
  /** Per-company speech rates (playbook.playbackRates), resolved server-side. */
  playbackRates?: Record<string, number>;
};

type BeatSegmentInput = {
  lineNumber: number;
  speaker: string;
  text: string;
};

function words(text: string): string[] {
  return text
    .replace(/[—–]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function wordCount(text: string): number {
  return words(text).length;
}

function splitSpeakerScript(script: string): SpeakerChunk[] {
  const matches = [...script.matchAll(/\b(Peter|Stewie)\s*:\s*/gi)];
  if (matches.length === 0) {
    return [{ speaker: "Peter", text: script.trim() }].filter((chunk) => chunk.text);
  }

  return matches
    .map((match, index) => {
      const next = matches[index + 1];
      return {
        speaker: match[1],
        text: script.slice(match.index! + match[0].length, next?.index ?? script.length).trim(),
      };
    })
    .filter((chunk) => chunk.text.length > 0);
}

function splitChunkIntoBeats(chunk: SpeakerChunk): string[] {
  const rawPieces = chunk.text
    .split(/(?<=[.!?])\s+|(?<=\.\.\.)\s+|(?<=—)\s+|(?<=-)\s+/)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const pieces = rawPieces.length > 0 ? rawPieces : [chunk.text];
  const beats: string[] = [];
  let current = "";

  for (const piece of pieces) {
    const merged = current ? `${current} ${piece}` : piece;
    if (wordCount(merged) <= 15) {
      current = merged;
      continue;
    }
    if (current) {
      beats.push(current);
    }
    if (wordCount(piece) > 18) {
      const tokens = words(piece);
      for (let index = 0; index < tokens.length; index += 11) {
        beats.push(tokens.slice(index, index + 11).join(" "));
      }
      current = "";
    } else {
      current = piece;
    }
  }
  if (current) beats.push(current);

  return beats
    .map((beat) => beat.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const LITERAL_NUMBER_WORD =
  "(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|single|double|triple|half|quarter|dozen)";
const LITERAL_MEASURED_CLAIM = new RegExp(
  String.raw`(?:\$\s*\d|\b\d+(?:[,.]\d+)*(?:\.\d+)?\s*(?:%|percent|x\b|dollars?|users?|traders?|teams?|followers?|minutes?|hours?|days?|weeks?|months?|offers?|sales?|wins?|losses?|pnl|returns?|leverage)\b|\b${LITERAL_NUMBER_WORD}\s+(?:percent|dollars?|users?|traders?|teams?|followers?|minutes?|hours?|days?|weeks?|months?|offers?|sales?|wins?|losses?|returns?)\b|\b(?:19|20)\d{2}\b)`,
  "i",
);
const LITERAL_SOURCE_SIGNAL =
  /(?:\b(?:according to|report(?:s|ed)?|stud(?:y|ies)|surveys?|research(?:ers?)?|data (?:shows?|showed|found|finds?|says?|said|reports?|reported|suggests?|suggested|indicates?|indicated|proves?|proved|reveals?|revealed|confirms?|confirmed|demonstrates?|demonstrated)|articles?|announcements?|polic(?:y|ies)|verified|timestamp(?:ed)?|leaderboard|pnl|p&l|trade history|receipts?)\b|\b(?:Google|Meta|Amazon|Microsoft|Apple|OpenAI|Anthropic|Nvidia|Robinhood|Coinbase|Binance|Bitcoin|Ethereum|Solana|Federal Reserve|Securities and Exchange Commission|Wall Street|Reuters|Bloomberg|CNBC|CoinDesk|Columbia|Roy Lee|SpaceX|Neuralink|Anduril|Korea|Korean|Japan|Japanese|China|Chinese|Vietnam|Vietnamese|Seoul|Tokyo)\b)/i;
const DAPITAL_GOSSIP_MARKET_ENTITY =
  /\b(?:Bitcoin|Ethereum|Solana|Dogecoin|Cardano|Avalanche|Hyperliquid|Sui|Toncoin|Chainlink|Litecoin|Polkadot|Nvidia|Micron|Kioxia|Samsung|Western Digital|Sandisk|SK hynix|Tesla|GameStop|Jerome Powell|Federal Reserve|Wall Street|Seoul|Tokyo|Shanghai|Hong Kong|Singapore|London|New York|Chicago|Korea|Korean|Japan|Japanese|China|Chinese|Europe|European|United States|America|American|Asia|Asian|BTC|ETH|SOL|BNB|XRP|DOGE|ADA|AVAX|TON|LINK|LTC|DOT|NVDA|MU|TSLA|GME|AMC|Fed|USA|US)\b|\bU\.S\.(?=\s|$)/gi;
const DAPITAL_LITERAL_PERFORMANCE_CLAIM =
  /(?:\$\s*\d[^\n.!?]{0,30}\b(?:profit|returns?|gains?|income|revenue|earnings?|pnl|loss(?:es)?)\b|\b(?:profit|returns?|gains?|income|revenue|earnings?|pnl|loss(?:es)?|win rate|accuracy|leverage)\b[^\n.!?]{0,45}\b(?:\$\s*)?\d+(?:[,.]\d+)*(?:\.\d+)?\s*(?:%|percent|x\b|dollars?)?)/i;
const LITERAL_CASE_SENSITIVE_AUTHORITY = /\bSEC\b/;
const NON_EVIDENTIARY_RESEARCH_JUDGMENT =
  /\b(?:(?:is|are|was|were)\s+not|(?:isn|aren|wasn|weren)['’]t|(?:that|this|it)(?:['’]s|\s+is)\s+not)\s+research\b/gi;
const LITERAL_GROUP_QUANTIFIER =
  /\b(?:all|every|most|many)\s+(?:accounts?|companies|people|posts?|teams?|traders?|users?)\b/i;
const LITERAL_UNIVERSAL_PRONOUN = /\b(?:nobody|no one|everyone|everybody)\b/i;
const LITERAL_EXTERNAL_UNIVERSAL_SCOPE =
  /\b(?:online|worldwide|globally|on the internet|in trading|(?:in|across|throughout) the (?:market|industry|world)|around the world|(?:among|across|throughout) (?:accounts?|companies|people|teams?|traders?|users?))\b/i;
const BOUNDED_PERSONAL_UNIVERSAL_SCENE =
  /\b(?:nobody|no one)\b[^\n.!?]{0,25}\b(?:kept|saved)\b[^\n.!?]{0,25}\boriginal\s+(?:message|post)\b[^\n.!?]{0,45}\bthey\b[^\n.!?]{0,20}\btheir\s+own\s+(?:summary|version)\b/i;
const DAPITAL_OFFICIAL_PRODUCT_SIGNAL =
  /\b(?:dapital|trade signals?|rank(?:s|ed|ing)? traders?|performance[- ]ranked|social[- ]first trading feed|global watchlists?|copy trades?|multi[- ]?(?:language|asset|chain)|global market conversations?|creator(?:s)? earn)\b/i;
const CLUELY_OFFICIAL_PRODUCT_SIGNAL =
  /\b(?:cluely|overlays?|screen[- ]?share|screen share|listens? to (?:your|the|a)?\s*(?:call|conversation)|sees? (?:your|the) screen|feeds? (?:you|me) (?:the )?(?:answer|response)|suggests? (?:the )?(?:answer|response|follow-up)|live context|real[- ]time (?:answer|assistant|prompt|cue)|invisible (?:desktop )?overlay|only you can see|doesn['’]?t render|does not render|hidden (?:during|on) screen)\b/i;

function inferEvidenceCompanyId(explicitCompanyId: string | undefined, texts: readonly string[]): string | undefined {
  const explicit = explicitCompanyId?.trim().toLowerCase();
  if (explicit) return explicit;
  const script = texts.join("\n");
  if (/\bdapital\b/i.test(script)) return "dapital";
  if (/\bcluely\b/i.test(script)) return "cluely";
  return undefined;
}

function hasLiteralUniversalExternal(text: string): boolean {
  return text.split(/[\n.!?]+/u).some((sentence) =>
    LITERAL_GROUP_QUANTIFIER.test(sentence) ||
    (
      LITERAL_UNIVERSAL_PRONOUN.test(sentence) &&
      (
        LITERAL_EXTERNAL_UNIVERSAL_SCOPE.test(sentence) ||
        !BOUNDED_PERSONAL_UNIVERSAL_SCENE.test(sentence)
      )
    )
  );
}

function hasLiteralSourceSignal(text: string): boolean {
  const evidenceText = text.replace(NON_EVIDENTIARY_RESEARCH_JUDGMENT, " ");
  return LITERAL_SOURCE_SIGNAL.test(evidenceText) ||
    LITERAL_CASE_SENSITIVE_AUTHORITY.test(evidenceText);
}

function hasDapitalLiteralSourceSignal(text: string): boolean {
  // Named assets, tickers, market authorities, and cities are permissible
  // fictional gossip for Dapital. Research/report language and unapproved
  // third-party brands remain literal-source claims.
  return hasLiteralSourceSignal(text.replace(DAPITAL_GOSSIP_MARKET_ENTITY, " "));
}

export function defaultCtaTokens(companyId: string | undefined): readonly string[] {
  if (companyId === "dapital") {
    return ["ALPHA", "FEED", "CREATOR", "PRIVATE", "TRADE"];
  }
  if (companyId === "cluely") {
    return [
      "CALL",
      "INTERVIEW",
      "MEETING",
      "NEGOTIATE",
      "cluelypeter20",
      // Historical tokens remain bindable for cached golden-v1 contracts.
      "CLUELY",
      "CLOSER",
      "CLUTCH",
      "INVISIBLE",
    ];
  }
  return [];
}

/** Everything classifyEvidenceExpectation decides after the CTA and
 * literal-proof prongs. Extracted verbatim so the topic-card classifier can
 * reuse the identical product-recognition order without duplicating it. */
function nonLiteralEvidenceExpectation(
  text: string,
  companyId: string | undefined,
): EvidenceExpectation {
  if (/\b(?:dapital|cluely)\b/i.test(text)) return "official_product";
  if (companyId === "dapital" && DAPITAL_OFFICIAL_PRODUCT_SIGNAL.test(text)) {
    return "official_product";
  }
  if (companyId === "cluely" && CLUELY_OFFICIAL_PRODUCT_SIGNAL.test(text)) {
    return "official_product";
  }
  // Questions, acknowledgements, reactions, transitions, and personal scene
  // narration still need a relevant visual, but not a fabricated source card.
  return "semantic";
}

export function classifyEvidenceExpectation(
  text: string,
  companyId: string | undefined,
  approvedCtaTokens: readonly string[],
): EvidenceExpectation {
  if (isCallToActionText(text, approvedCtaTokens)) return "cta";
  // Concrete numbers, number words, named external entities, and explicit
  // source/report language need literal proof. This check intentionally runs
  // before product recognition so a numerical product claim cannot be
  // downgraded to a generic official-product demonstration.
  const literalMeasuredClaim = companyId === "dapital"
    ? DAPITAL_LITERAL_PERFORMANCE_CLAIM.test(text)
    : LITERAL_MEASURED_CLAIM.test(text);
  const literalSourceSignal = companyId === "dapital"
    ? hasDapitalLiteralSourceSignal(text)
    : hasLiteralSourceSignal(text);
  const literalUniversalScope = companyId === "dapital"
    ? false
    : hasLiteralUniversalExternal(text);
  if (literalMeasuredClaim || literalSourceSignal || literalUniversalScope) {
    return "literal_source";
  }
  return nonLiteralEvidenceExpectation(text, companyId);
}

/**
 * Topic-card scoped classifier (PARKOURFORGE_TOPIC_CARDS only). A line whose
 * facts come from a harvested topic card is already fact-checked against that
 * card's FACTS block by validateTopicBoundScriptFacts and the reviewer's
 * FACTS-ONLY rule, so it does not need a screenshot receipt to be spoken. This
 * skips ONLY the literal-proof prong; CTA and official-product recognition are
 * byte-identical, so the canonical brand bridge and CTA keep their real/official
 * asset requirements. Never call this for an evergreen/legacy script.
 */
export function classifyTopicSourcedEvidenceExpectation(
  text: string,
  companyId: string | undefined,
  approvedCtaTokens: readonly string[],
): EvidenceExpectation {
  if (isCallToActionText(text, approvedCtaTokens)) return "cta";
  return nonLiteralEvidenceExpectation(text, companyId);
}

function classifyBeat(
  text: string,
  index: number,
  total: number,
  expectation: EvidenceExpectation,
): BeatFunction {
  const lower = text.toLowerCase();
  if (expectation === "cta") return "cta";
  if (index === 0) return "hook";
  if (/\bguaranteed|stops|leverage|risk|ain't\b/.test(lower)) return "limitation";
  if (expectation === "official_product") return "proof";
  if (expectation === "literal_source") return "claim";
  if (index >= total - 2 || /\bexit liquidity|done being|verdict|low-key yeah\b/.test(lower)) {
    return "verdict";
  }
  if (/\bnah|but|then|translated|timeline|done|lag|hours|last|first\b/.test(lower)) {
    return "contrast";
  }
  return "contrast";
}

function evidenceTypeFor(functionType: BeatFunction, text: string): EvidenceCardType {
  const lower = text.toLowerCase();
  if (functionType === "hook") return "conflict_card";
  if (functionType === "cta") return "cta_card";
  if (functionType === "verdict") return "verdict_card";
  if (functionType === "limitation") return "limitation_card";
  if (/\b5x|hours|last|first\b/.test(lower)) return "comparison_card";
  if (/\bkorean|chinese|vietnamese|telegrams|language\b/.test(lower)) return "source_card";
  if (/\bdapital|feed|signals|ranked|printing\b/.test(lower)) return "source_card";
  return functionType === "claim" || functionType === "proof" || functionType === "contrast"
    ? "source_card"
    : "none";
}

function sfxTriggerFor(functionType: BeatFunction, cardType: EvidenceCardType, text: string): BeatSfxTrigger {
  if (functionType === "cta") return "cta_hit";
  if (functionType === "verdict") return "verdict_hit";
  if (functionType === "contrast" || /\bbut|nah|then|done|last|first\b/i.test(text)) {
    return "contrast_turn";
  }
  if (/\b\d+x|\d+%|\$|\bhours?\b/i.test(text)) return "number_hit";
  return cardType === "none" ? "none" : "broll_in";
}

function sfxTypeFor(trigger: BeatSfxTrigger): SfxEvent["type"] {
  if (trigger === "number_hit") return "hit";
  if (trigger === "contrast_turn") return "whoosh";
  if (trigger === "verdict_hit") return "impact";
  if (trigger === "cta_hit") return "cta_pop";
  return trigger === "none" ? "transition_pop" : "card_pop";
}

function emotionFor(functionType: BeatFunction, speaker: string, text: string): BeatTimelineBeat["audio"]["emotion"] {
  const lower = text.toLowerCase();
  if (functionType === "cta") return "cta";
  if (functionType === "limitation") return "warning";
  if (functionType === "verdict" || functionType === "proof") return "confident";
  if (speaker.toLowerCase() === "stewie" || /\bcooked|over|bro|bet\b/.test(lower)) return "panic";
  if (/\bnah|no cap|basically\b/.test(lower)) return "skeptical";
  return "matter_of_fact";
}

function emphasizeWords(text: string): string[] {
  return words(text)
    .map((token) => token.replace(/^[^\w$]+|[^\w$]+$/g, ""))
    .filter(Boolean)
    .filter((token) => (
      /\d/.test(token) ||
      /^[A-Z]{2,}$/.test(token) ||
      /\b(Dapital|Korean|Chinese|Vietnamese|Telegrams|English|LAST|FIRST|guaranteed|leverage|exit|liquidity|signals|printing|clout)\b/i.test(token)
    ))
    .slice(0, 5);
}

function captionKeywords(text: string, functionType: BeatFunction): string[] {
  const emph = emphasizeWords(text);
  const candidates = words(text)
    .map((token) => token.replace(/^[^\w$]+|[^\w$]+$/g, ""))
    .filter((token) => token.length > 0)
    .filter((token) => !STOP_WORDS.has(token.toLowerCase()))
    .filter((token) => token.length > 2 || /\d/.test(token));
  const merged = [...emph, ...candidates]
    .map((token) => token.toUpperCase())
    .filter((token, index, all) => all.indexOf(token) === index);

  if (functionType === "hook" && /\b5x/i.test(text)) {
    return ["ALREADY", "5X'D", "EVERY TIME"];
  }
  if (/\bDapital\b/i.test(text)) {
    return ["DAPITAL", "PULLS SIGNALS"];
  }
  if (/\bguaranteed\b/i.test(text)) {
    return ["NOT GUARANTEED", "SET STOPS"];
  }
  if (/\bexit liquidity\b/i.test(text)) {
    return ["DONE BEING", "EXIT LIQUIDITY"];
  }
  return merged.slice(0, Math.max(2, Math.min(4, merged.length || 2)));
}

function assetForBeat(cardType: EvidenceCardType, text: string): string | undefined {
  const lower = text.toLowerCase();
  if (cardType === "cta_card") return "/assets/brand-reference/dapital/alpha-cta-card-clean.png";
  if (/\bdapital|feed|ranked|signals\b/.test(lower)) {
    return "/assets/brand-reference/dapital/homepage-feed-focus-tight.png";
  }
  if (/\bkorean|chinese|vietnamese|language|translated\b/.test(lower)) {
    return "/assets/brand-reference/dapital/global-signal-map-clean.png";
  }
  if (/\b5x|timeline|late|last\b/.test(lower)) {
    return "/assets/brand-reference/dapital/late-screenshot-concept-clean.png";
  }
  if (cardType === "conflict_card") return "/assets/brand-reference/dapital/buying-the-top-concept-clean.png";
  if (cardType === "verdict_card" || cardType === "limitation_card") {
    return "/assets/brand-reference/dapital/pre-english-signal-clean.png";
  }
  return "/assets/brand-reference/dapital/language-arbitrage-hook-clean.png";
}

function cardTitle(cardType: EvidenceCardType, text: string): string {
  if (cardType === "conflict_card") return "LAST TO THE COIN";
  if (cardType === "comparison_card") return /\b5x/i.test(text) ? "ALREADY 5X'D" : "LAG COSTS HOURS";
  if (cardType === "source_card") {
    return /\bdapital/i.test(text) ? "SIGNALS IN YOUR FEED" : "PRE-ENGLISH SIGNALS";
  }
  if (cardType === "limitation_card") return "RISK CHECK";
  if (cardType === "verdict_card") return "STOP BEING EXIT LIQUIDITY";
  if (cardType === "cta_card") return "COMMENT ALPHA";
  return "DAPITAL";
}

function cardLines(text: string, functionType: BeatFunction): string[] {
  if (functionType === "cta") return ["Get the invite context", "No profit promises"];
  const keys = captionKeywords(text, functionType);
  return keys.length > 0 ? keys.slice(0, 3) : [text.slice(0, 42)];
}

function encodeCardUrl(beat: BeatTimelineBeat): string {
  const payload = {
    kind: beat.function === "cta" || beat.evidenceCard.type === "verdict_card" ? "playbook_card" : "source_receipt",
    eyebrow: "DAPITAL",
    title: beat.evidenceCard.title,
    lines: beat.evidenceCard.lines,
  };
  const raw = Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `card://${raw}`;
}

function beatDurationSec(text: string): number {
  const estimated = (wordCount(text) / TARGET_WPM) * 60;
  return Math.max(MIN_BEAT_SEC, Math.min(MAX_BEAT_SEC, estimated + 0.18));
}

export function compileBeatTimelineFromScript(script: string, options: CompileOptions = {}): BeatTimeline {
  const sourceChunks = splitSpeakerScript(script);
  const companyId = inferEvidenceCompanyId(options.companyId, sourceChunks.map((chunk) => chunk.text));
  const approvedCtaTokens = options.approvedCtaTokens ?? defaultCtaTokens(companyId);
  const cta = options.ctaText ?? (
    companyId === "cluely"
      ? `Peter: ${pickCluelyCta(approvedCtaTokens[0] ?? "CALL", script)}`
      : `Peter: ${pickDapitalCta(approvedCtaTokens[0] ?? "ALPHA", script)}`
  );
  // Don't append a CTA when the script already closes with its own comment-CTA —
  // v3 scripts end with e.g. "ALPHA's in the comments", and appending the default
  // CTA on top produced a jarring double-CTA (operator-reported).
  const scriptHasCta = sourceChunks.some((chunk) =>
    isCallToActionText(chunk.text, approvedCtaTokens)
  );
  const appendCta = options.appendCta ?? !scriptHasCta;
  const chunks = appendCta ? [...sourceChunks, ...splitSpeakerScript(cta)] : sourceChunks;
  const beatInputs = chunks.flatMap((chunk) =>
    splitChunkIntoBeats(chunk).map((text) => ({
      speaker: chunk.speaker,
      text,
    })),
  );

  let cursorSec = 0;
  const total = beatInputs.length;
  const beats = beatInputs.map((input, index): BeatTimelineBeat => {
    const expectation = classifyEvidenceExpectation(input.text, companyId, approvedCtaTokens);
    const functionType = classifyBeat(input.text, index, total, expectation);
    const cardType = evidenceTypeFor(functionType, input.text);
    const sfxTrigger = sfxTriggerFor(functionType, cardType, input.text);
    const durationSec = beatDurationSec(input.text);
    const beat: BeatTimelineBeat = {
      id: `beat-${String(index + 1).padStart(2, "0")}`,
      lineNumber: (options.startLineNumber ?? 1) + index,
      speaker: input.speaker,
      function: functionType,
      spokenText: input.text,
      captionKeywords: captionKeywords(input.text, functionType),
      emphasisWords: emphasizeWords(input.text),
      startSec: Number(cursorSec.toFixed(3)),
      durationSec: Number(durationSec.toFixed(3)),
      evidenceCard: {
        type: cardType,
        title: cardTitle(cardType, input.text),
        lines: cardLines(input.text, functionType),
        expectation,
        sourceRequired: expectation === "literal_source",
        assetUrl: assetForBeat(cardType, input.text),
      },
      sfx: {
        trigger: sfxTrigger,
        type: sfxTypeFor(sfxTrigger),
        reason: sfxTrigger === "none" ? "no strong sync moment" : `${cardType}_in`,
      },
      audio: {
        targetWpm: TARGET_WPM,
        emotion: emotionFor(functionType, input.speaker, input.text),
        maxPauseMs: 350,
        playbackRate: exclusiveBeatAudioPlaybackRate(input.speaker, options.playbackRates),
      },
    };
    cursorSec += durationSec;
    return beat;
  });

  return {
    version: "1.0",
    source: "script_compiler",
    target: {
      wpmMin: 140,
      wpmMax: 170,
      beatDurationSecMin: 2,
      beatDurationSecMax: 4,
      maxSilentGapSec: 1,
      targetEvidenceCards: [8, 12],
      targetSfxEvents: [3, 6],
    },
    beats,
  };
}

export function compileBeatTimelineFromSegments(
  segments: BeatSegmentInput[],
  options: Omit<CompileOptions, "startLineNumber"> = {},
): BeatTimeline {
  const companyId = inferEvidenceCompanyId(options.companyId, segments.map((segment) => segment.text));
  const approvedCtaTokens = options.approvedCtaTokens ?? defaultCtaTokens(companyId);
  const cta = options.ctaText ?? (
    companyId === "cluely"
      ? pickCluelyCta(
          approvedCtaTokens[0] ?? "CALL",
          segments.map((segment) => segment.text).join("\n"),
        )
      : pickDapitalCta(
          approvedCtaTokens[0] ?? "ALPHA",
          segments.map((segment) => segment.text).join("\n"),
        )
  );
  const hasCta = segments.some((segment) =>
    isCallToActionText(segment.text, approvedCtaTokens)
  );
  const sourceSegments = options.appendCta === false || hasCta
    ? segments
    : [
        ...segments,
        {
          lineNumber: Math.max(0, ...segments.map((segment) => segment.lineNumber)) + 1,
          speaker: "Peter",
          text: cta,
        },
      ];
  const beatInputs = sourceSegments.flatMap((segment) =>
    splitChunkIntoBeats({ speaker: segment.speaker, text: segment.text }).map((text) => ({
      lineNumber: segment.lineNumber,
      speaker: segment.speaker,
      text,
    })),
  );

  let cursorSec = 0;
  const total = beatInputs.length;
  const beats = beatInputs.map((input, index): BeatTimelineBeat => {
    const expectation = classifyEvidenceExpectation(input.text, companyId, approvedCtaTokens);
    const functionType = classifyBeat(input.text, index, total, expectation);
    const cardType = evidenceTypeFor(functionType, input.text);
    const sfxTrigger = sfxTriggerFor(functionType, cardType, input.text);
    const durationSec = beatDurationSec(input.text);
    const beat: BeatTimelineBeat = {
      id: `beat-${String(index + 1).padStart(2, "0")}`,
      lineNumber: input.lineNumber,
      speaker: input.speaker,
      function: functionType,
      spokenText: input.text,
      captionKeywords: captionKeywords(input.text, functionType),
      emphasisWords: emphasizeWords(input.text),
      startSec: Number(cursorSec.toFixed(3)),
      durationSec: Number(durationSec.toFixed(3)),
      evidenceCard: {
        type: cardType,
        title: cardTitle(cardType, input.text),
        lines: cardLines(input.text, functionType),
        expectation,
        sourceRequired: expectation === "literal_source",
        assetUrl: assetForBeat(cardType, input.text),
      },
      sfx: {
        trigger: sfxTrigger,
        type: sfxTypeFor(sfxTrigger),
        reason: sfxTrigger === "none" ? "no strong sync moment" : `${cardType}_in`,
      },
      audio: {
        targetWpm: TARGET_WPM,
        emotion: emotionFor(functionType, input.speaker, input.text),
        maxPauseMs: 350,
        playbackRate: exclusiveBeatAudioPlaybackRate(input.speaker, options.playbackRates),
      },
    };
    cursorSec += durationSec;
    return beat;
  });

  return {
    version: "1.0",
    source: "script_compiler",
    target: {
      wpmMin: 140,
      wpmMax: 170,
      beatDurationSecMin: 2,
      beatDurationSecMax: 4,
      maxSilentGapSec: 1,
      targetEvidenceCards: [8, 12],
      targetSfxEvents: [3, 6],
    },
    beats,
  };
}

/** Script dialogue quotes leak into caption words ("'WHAT" on screen) —
 * strip quote punctuation from word EDGES only, so AREN'T/IT'S survive. */
function cleanCaptionWord(text: string): string {
  const cleaned = text.replace(/^["'‘’“”‛`]+/, "").replace(/["'‘’“”‛`]+$/, "");
  return cleaned || text;
}

function captionBeatWidth(words: Array<{ text: string }>): number {
  return words.reduce((sum, word, index) => {
    const clean = cleanCaptionWord(word.text);
    const weight =
      /\d{4,}|[A-Z]{2,}|\/|\./.test(clean) ? 1.15 :
      clean.length <= 2 ? 0.7 :
      1;
    return sum + clean.length * weight + (index > 0 ? 0.9 : 0);
  }, 0);
}

function chunkCaptionWordsForReading<T extends { text: string }>(words: T[]): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  const maxWidth = 24;
  for (const word of words) {
    const candidate = [...current, word];
    if (current.length > 0 && (current.length >= 3 || captionBeatWidth(candidate) > maxWidth)) {
      chunks.push(current);
      current = [];
    }
    current.push(word);
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return rebalanceReadableCaptionChunks(chunks, {
    displayWidth: captionBeatWidth,
    maxDisplayWidth: 30,
    maxWords: 4,
  });
}

function keywordCaptionGroupsForBeat(
  beat: BeatTimelineBeat,
  localStartFrame: number,
  durationFrames: number,
  segmentWords: FrameSegment["words"] = [],
): FrameCaptionGroup[] {
  const startFrame = Math.max(0, localStartFrame);
  const timedWords = segmentWords
    .filter((word) => {
      const midpoint = (word.startFrame + word.endFrame) / 2;
      return midpoint >= startFrame && midpoint < startFrame + durationFrames;
    })
    .sort((left, right) => left.startFrame - right.startFrame);
  if (timedWords.length > 0) {
    const groups: FrameCaptionGroup[] = [];
    for (const chunk of chunkCaptionWordsForReading(timedWords)) {
      const displayWords = chunk.map((word) => ({
        ...word,
        text: cleanCaptionWord(word.text).toUpperCase(),
      }));
      const text = formatCaptionText(displayWords);
      const highlighted = /\d|DAPITAL|ALPHA|LAST|FIRST|GUARANTEED|EXIT|SIGNALS|KOREAN|CHINESE|VIETNAMESE|TELEGRAM|HOURS/i.test(text);
      groups.push({
        text,
        startFrame: chunk[0].startFrame,
        endFrame: Math.max(chunk[0].startFrame + 10, chunk[chunk.length - 1].endFrame),
        words: chunk.map((word) => ({
          text: cleanCaptionWord(word.text).toUpperCase(),
          startFrame: word.startFrame,
          endFrame: word.endFrame,
          highlighted: highlighted || /\d|dapital|alpha|last|first|guaranteed|exit|signals|korean|chinese|vietnamese|telegram|hours/i.test(word.text),
          highlightColor: /\d|guaranteed|hours/i.test(word.text) ? "#FACC15" : "#34D399",
        })),
        layout: {
          fontSize: text.length > 20 ? 72 : 86,
          lines: [text],
          yPercent: 52,
          xPercent: 50,
          maxWidth: 860,
          textAlign: "center",
          anchor: "center",
          themeId: "mint-white",
          animationId: "pop",
        },
      });
    }
    return groups;
  }
  const timedStartFrame = timedWords[0]?.startFrame ?? startFrame;
  const timedEndFrame = timedWords[timedWords.length - 1]?.endFrame ?? startFrame + durationFrames;
  const safeDurationFrames = Math.max(18, timedEndFrame - timedStartFrame);
  const keywords = beat.captionKeywords.length > 0 ? beat.captionKeywords : words(beat.spokenText).slice(0, 3);
  const keywordChunks = chunkCaptionWordsForReading(
    keywords.map((text) => ({ text })),
  );
  const groups: FrameCaptionGroup[] = [];

  let keywordIndex = 0;
  for (const chunkItems of keywordChunks) {
    const chunk = chunkItems.map((item) => item.text);
    const chunkStart = timedStartFrame + Math.round((safeDurationFrames * keywordIndex) / Math.max(1, keywords.length));
    const chunkEnd = keywordIndex + chunk.length >= keywords.length
      ? timedStartFrame + safeDurationFrames
      : timedStartFrame + Math.round((safeDurationFrames * (keywordIndex + chunk.length)) / Math.max(1, keywords.length));
    const chunkWords = chunk.map((token, wordIndex) => ({
      text: token,
      startFrame: chunkStart + wordIndex * Math.max(4, Math.floor((chunkEnd - chunkStart) / Math.max(1, chunk.length))),
      endFrame: wordIndex === chunk.length - 1
        ? chunkEnd
        : chunkStart + (wordIndex + 1) * Math.max(4, Math.floor((chunkEnd - chunkStart) / Math.max(1, chunk.length))),
      highlighted: /\d|DAPITAL|ALPHA|LAST|FIRST|GUARANTEED|EXIT|SIGNALS/.test(token),
      highlightColor: /\d|ALPHA|GUARANTEED/.test(token) ? "#FACC15" : "#34D399",
    }));
    const text = formatCaptionText(chunkWords);
    groups.push({
      text,
      startFrame: chunkStart,
      endFrame: Math.max(chunkStart + 12, chunkEnd),
      words: chunkWords,
      layout: {
        fontSize: text.length > 20 ? 74 : 88,
        lines: [text],
        yPercent: 52,
        xPercent: 50,
        maxWidth: 860,
        textAlign: "center",
        anchor: "center",
        themeId: "mint-white",
        animationId: "pop",
      },
    });
    keywordIndex += chunk.length;
  }

  return groups;
}

function normalizeCaptionGroupTiming(groups: FrameCaptionGroup[], segmentFrames: number): FrameCaptionGroup[] {
  const sorted = [...groups].sort((left, right) => left.startFrame - right.startFrame || left.endFrame - right.endFrame);
  let cursor = 0;
  return sorted
    .map((group) => {
      const originalStart = group.startFrame;
      const originalEnd = Math.max(group.endFrame, originalStart + 12);
      const startFrame = Math.max(cursor, originalStart);
      const endFrame = Math.min(segmentFrames, Math.max(startFrame + 10, originalEnd));
      const shift = startFrame - originalStart;
      cursor = endFrame;
      return {
        ...group,
        startFrame,
        endFrame,
        words: group.words.map((word) => ({
          ...word,
          startFrame: Math.max(startFrame, Math.min(endFrame - 1, word.startFrame + shift)),
          endFrame: Math.max(startFrame + 1, Math.min(endFrame, word.endFrame + shift)),
        })),
      };
    })
    .filter((group) => group.endFrame > group.startFrame && group.startFrame < segmentFrames);
}

function rebalanceCaptionGroupsForReading(groups: FrameCaptionGroup[]): FrameCaptionGroup[] {
  const sorted = [...groups].sort((left, right) => left.startFrame - right.startFrame || left.endFrame - right.endFrame);
  const chunks = rebalanceReadableCaptionChunks(
    sorted.map((group) => group.words),
    {
      displayWidth: captionBeatWidth,
      maxDisplayWidth: 30,
      maxWords: 4,
    },
  );

  return chunks.map((chunk) => {
    const source = sorted.find((group) => group.words.some((word) => word === chunk[0])) ?? sorted[0];
    const text = formatCaptionText(chunk);
    return {
      text,
      startFrame: chunk[0]?.startFrame ?? source.startFrame,
      endFrame: Math.max(
        (chunk[0]?.startFrame ?? source.startFrame) + 10,
        chunk[chunk.length - 1]?.endFrame ?? source.endFrame,
      ),
      words: chunk,
      layout: {
        ...source.layout,
        fontSize: text.length > 20 ? Math.min(source.layout.fontSize, 74) : source.layout.fontSize,
        lines: [text],
      },
    };
  });
}

function brollForBeat(
  beat: BeatTimelineBeat,
  localStartFrame: number,
  durationFrames: number,
): FrameBroll | null {
  if (beat.evidenceCard.type === "none") return null;
  const localStart = Math.max(0, localStartFrame);
  const displayFrames = Math.max(26, durationFrames);
  const url = beat.evidenceCard.assetUrl ?? encodeCardUrl(beat);
  return {
    url,
    startFrame: localStart,
    endFrame: localStart + displayFrames,
    sourceDurationSec: beat.durationSec,
    source: url.startsWith("card://") ? "generated" : "manual",
    mediaType: "image",
    query: beat.evidenceCard.type,
    title: beat.evidenceCard.title,
    anchorPhrase: beat.captionKeywords.join(" "),
    attributionSource: "beat_timeline",
  };
}

// Reference winners use 0-4 purposeful SFX per video, landing only on visual
// entrances and key numbers — contrast turns fire on nearly every beat and
// would flood the mix, so they are excluded from event generation.
const AUDIBLE_SFX_TRIGGERS = new Set<BeatSfxTrigger>([
  "broll_in",
  "number_hit",
  "verdict_hit",
  "cta_hit",
]);
const MIN_SFX_SPACING_SEC = 8;
const MAX_SFX_EVENTS = 6;

/**
 * Enforces the calibrated SFX density on ANY event list. Every producer of
 * sfxEvents (beat compiler, dapital/cluely gallery appliers) must run its
 * final list through this, otherwise downstream merges silently reflood the
 * mix past the 3-6 event reference band.
 */
export function capSfxEventDensity(events: SfxEvent[], fps = DEFAULT_FPS): SfxEvent[] {
  const sorted = [...events].sort((left, right) => left.frame - right.frame);
  const capped: SfxEvent[] = [];
  for (const event of sorted) {
    const previous = capped[capped.length - 1];
    if (previous && event.frame - previous.frame < Math.round(fps * MIN_SFX_SPACING_SEC)) {
      if ((event.volume ?? 0) > (previous.volume ?? 0)) {
        capped[capped.length - 1] = event;
      }
      continue;
    }
    capped.push(event);
  }
  return capped.slice(0, MAX_SFX_EVENTS);
}

export function buildSfxEventsFromBeatTimeline(timeline: BeatTimeline, fps = DEFAULT_FPS): SfxEvent[] {
  const raw = timeline.beats
    .filter((beat) => AUDIBLE_SFX_TRIGGERS.has(beat.sfx.trigger))
    .map((beat) => ({
      frame: Math.round(beat.startSec * fps),
      type: beat.sfx.type,
      volume:
        beat.sfx.type === "impact" ? 0.42 :
        beat.sfx.type === "hit" ? 0.36 :
        beat.sfx.type === "whoosh" ? 0.34 :
        beat.sfx.type === "cta_pop" ? 0.32 :
        0.3,
      assetPath: SFX_ASSETS[beat.sfx.type],
      reason: `${beat.id}:${beat.sfx.reason}`,
    } satisfies SfxEvent));

  return capSfxEventDensity(raw, fps);
}

export function defaultMusicBed(assetPath?: string): MusicBed {
  return {
    enabled: true,
    assetPath: assetPath ?? DEFAULT_MUSIC_BED,
    volume: 0.145,
    ducking: {
      enabled: true,
      voiceActiveVolume: 0.118,
      noVoiceVolume: 0.17,
    },
  };
}

function maxBrollGapSec(beats: BeatTimelineBeat[]): number {
  const starts = beats
    .filter((beat) => beat.evidenceCard.type !== "none")
    .map((beat) => beat.startSec)
    .sort((left, right) => left - right);
  if (starts.length < 2) return starts.length === 0 ? 999 : 0;
  let maxGap = starts[0];
  for (let index = 1; index < starts.length; index++) {
    maxGap = Math.max(maxGap, starts[index] - starts[index - 1]);
  }
  return Number(maxGap.toFixed(2));
}

export function buildViralQaReport(timeline: BeatTimeline, sfxEvents = buildSfxEventsFromBeatTimeline(timeline)): ViralQaReport {
  const totalDurationSec = timeline.beats.reduce((max, beat) => Math.max(max, beat.startSec + beat.durationSec), 0);
  const totalWords = timeline.beats.reduce((sum, beat) => sum + wordCount(beat.spokenText), 0);
  const estimatedWpm = totalDurationSec > 0 ? Math.round((totalWords / totalDurationSec) * 60) : 0;
  const evidenceCardCount = timeline.beats.filter((beat) => beat.evidenceCard.type !== "none").length;
  const maxCaptionWords = Math.max(0, ...timeline.beats.map((beat) => Math.max(...beat.captionKeywords.map((item) => words(item).length), 0)));
  const maxBeatDurationSec = Math.max(0, ...timeline.beats.map((beat) => beat.durationSec));
  const issues: ViralQaReport["issues"] = [];

  if (estimatedWpm < timeline.target.wpmMin) {
    issues.push({ severity: "warning", message: `Estimated WPM is slow: ${estimatedWpm}` });
  }
  if (estimatedWpm > timeline.target.wpmMax + 20) {
    issues.push({ severity: "warning", message: `Estimated WPM may be too fast: ${estimatedWpm}` });
  }
  if (evidenceCardCount < timeline.target.targetEvidenceCards[0]) {
    issues.push({ severity: "error", message: `Evidence card count is low: ${evidenceCardCount}` });
  }
  if (sfxEvents.length < timeline.target.targetSfxEvents[0]) {
    issues.push({ severity: "warning", message: `SFX event count is light: ${sfxEvents.length}` });
  }
  if (maxBrollGapSec(timeline.beats) > 5) {
    issues.push({ severity: "warning", message: `B-roll gap is long: ${maxBrollGapSec(timeline.beats)}s` });
  }
  if (!timeline.beats.some((beat) => beat.function === "cta")) {
    issues.push({ severity: "error", message: "CTA beat is missing" });
  }
  for (const beat of timeline.beats) {
    if (beat.durationSec > timeline.target.beatDurationSecMax + 0.25) {
      issues.push({ severity: "warning", message: `Beat is long: ${beat.durationSec}s`, beatId: beat.id });
    }
    if (beat.captionKeywords.some((keyword) => words(keyword).length > 5)) {
      issues.push({ severity: "warning", message: "Caption keyword group is too long", beatId: beat.id });
    }
  }

  const score = Math.max(0, 100 - issues.reduce((sum, issue) => sum + (issue.severity === "error" ? 18 : 7), 0));
  return {
    status: issues.some((issue) => issue.severity === "error")
      ? "fail"
      : issues.length > 0
        ? "needs_review"
        : "pass",
    score,
    metrics: {
      totalDurationSec: Number(totalDurationSec.toFixed(2)),
      wordCount: totalWords,
      estimatedWpm,
      beatCount: timeline.beats.length,
      evidenceCardCount,
      sfxEventCount: sfxEvents.length,
      maxBeatDurationSec: Number(maxBeatDurationSec.toFixed(2)),
      maxBrollGapSec: maxBrollGapSec(timeline.beats),
      maxCaptionWords,
      ctaPresent: timeline.beats.some((beat) => beat.function === "cta"),
    },
    issues,
  };
}

export function applyBeatTimelineToFrameProps(
  props: MainCompositionInputProps,
  timeline: BeatTimeline,
  options: {
    musicAssetPath?: string;
  } = {},
): MainCompositionInputProps {
  const fps = props.fps ?? DEFAULT_FPS;
  const beatsByLine = new Map<number, BeatTimelineBeat[]>();
  for (const beat of timeline.beats) {
    const list = beatsByLine.get(beat.lineNumber) ?? [];
    list.push(beat);
    beatsByLine.set(beat.lineNumber, list);
  }

  const segments = props.segments.map((segment) => {
    const beats = beatsByLine.get(segment.lineNumber)?.sort((left, right) => left.startSec - right.startSec);
    if (!beats?.length) return segment;
    const totalBeatSec = beats.reduce((sum, beat) => sum + beat.durationSec, 0) || beats.length;
    let cursorFrame = 0;
    const laidOut = beats.map((beat, index) => {
      const remainingFrames = segment.durationInFrames - cursorFrame;
      const proportionalFrames = Math.round((segment.durationInFrames * beat.durationSec) / totalBeatSec);
      const durationFrames = index === beats.length - 1
        ? Math.max(18, remainingFrames)
        : Math.max(18, Math.min(remainingFrames, proportionalFrames));
      const layout = {
        beat,
        startFrame: cursorFrame,
        durationFrames,
      };
      cursorFrame = Math.min(segment.durationInFrames, cursorFrame + durationFrames);
      return layout;
    });
    const rawCaptionGroups = laidOut.flatMap(({ beat, startFrame, durationFrames }) =>
      keywordCaptionGroupsForBeat(beat, startFrame, durationFrames, segment.words)
    );
    const captionGroups = normalizeCaptionGroupTiming(
      rebalanceCaptionGroupsForReading(rawCaptionGroups),
      segment.durationInFrames,
    );
    const brolls = beats
      .map((beat, index) => {
        const layout = laidOut[index];
        return brollForBeat(beat, layout.startFrame, layout.durationFrames);
      })
      .filter((item): item is FrameBroll => item !== null)
      .map((item) => ({
        ...item,
        endFrame: Math.min(segment.durationInFrames, item.endFrame),
      }))
      .filter((item) => item.endFrame > item.startFrame);
    const firstBeat = beats[0];
    return {
      ...segment,
      audioPlaybackRate: firstBeat?.audio.playbackRate ?? segment.audioPlaybackRate,
      captionGroups,
      broll: brolls[0] ?? null,
      brolls,
    };
  });

  const sfxEvents = buildSfxEventsFromBeatTimeline(timeline, fps);
  const viralQa = buildViralQaReport(timeline, sfxEvents);
  return {
    ...props,
    beatTimeline: timeline,
    musicBed: props.musicBed ?? defaultMusicBed(options.musicAssetPath),
    sfxEvents,
    qualityReport: {
      brollSkipped: [],
      ttsNormalizations: [],
      captionWarnings: [],
      ...props.qualityReport,
      viralQa,
    },
    segments,
  };
}
