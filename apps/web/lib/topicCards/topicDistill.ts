/**
 * Topic cards — distillation (deterministic pre-score, LLM prompt/schema,
 * deterministic post-checks, card assembly).
 *
 * Split of trust: the LLM only ranks meme-ability and writes the four-hook
 * fields. Everything factual is deterministic — candidates carry receipts in,
 * and a post-check drops any topic whose emitted text names a number that
 * cannot be pinned to a cited fact's verbatim receipt. Hard floor (no
 * named-third-party attacks, no guaranteed outcomes, no fabricated stats) is
 * embedded in the prompt AND lexically enforced after.
 */
import {
  TOPIC_CARD_SCHEMA_VERSION,
  TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION,
  utcDateKey,
  type TopicCard,
  type TopicCardFile,
  type TopicCompanyId,
  type TopicFact,
  type TopicIntegrationStyleWeights,
  type TopicReceiptGrade,
} from "@/lib/topicCards/topicCardSchema";
import type { TopicCandidate } from "@/lib/topicCards/topicSources";
import {
  isDuplicateTopicKey,
  topicKeyShingles,
  type TopicLedgerEntry,
} from "@/lib/topicCards/topicLedger";

export const TOPICS_PER_CARD = 6;
export const DISTILL_CANDIDATE_LIMIT = 12;
export const DISTILL_TEMPERATURE = 0.4;
export const DEFAULT_TOPIC_LLM_TIMEOUT_MS = 90_000;

export function topicLlmTimeoutMs(raw = process.env.PARKOURFORGE_TOPIC_LLM_TIMEOUT_MS): number {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_TOPIC_LLM_TIMEOUT_MS;
  return Math.max(30_000, Math.min(180_000, parsed));
}

/** Matches the design example; authoring may override via env at draw time. */
export const DEFAULT_INTEGRATION_STYLE_WEIGHTS: TopicIntegrationStyleWeights = {
  receipt: 0.4,
  cameo: 0.25,
  punchline: 0.2,
  none: 0.15,
};

/** General AI/tech news has no honest Cluely product role unless the receipts
 * themselves establish a career/interview context. Keep those topics as pure
 * editorial instead of forcing an unrelated live-interview scene. The normal
 * 70% golden lane remains ad-bearing, so this also provides the intended
 * healthy non-ad share without hiding a product pitch in every news item. */
export const CLUELY_AI_TECH_EDITORIAL_WEIGHTS: TopicIntegrationStyleWeights = {
  receipt: 0,
  cameo: 0,
  punchline: 0,
  none: 1,
};

export const TOPIC_HARD_FLOOR_PROMPT = [
  "HARD FLOOR (non-negotiable, violations are discarded):",
  "- No attacks on named third parties (people or companies). Discuss events, not villains.",
  "- No guaranteed outcomes. Never promise profit, a job, or a result.",
  "- No fabricated stats. Every number you write must appear verbatim in the FACTS you cite.",
].join("\n");

export function freshnessHalfLifeHours(companyId: TopicCompanyId): number {
  return companyId === "dapital" ? 12 : 24;
}

const NICHE_KEYWORDS: Record<TopicCompanyId, RegExp> = {
  dapital:
    /\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|coin|token|defi|stablecoin|etf|altcoin|blockchain|exchange|liquidat\w*|market|trading|rally|selloff|fear|greed|bull|bear|whale|halving|airdrops?|onchain|nft)\b/i,
  cluely:
    /\b(ai|artificial intelligence|llm|gpt|chatgpt|claude|gemini|copilot|agent|model|interview|job|jobs|hiring|layoffs?|career|resume|recruiter|engineer\w*|developer|coding|programm\w*|salary|remote|startup|openai|anthropic|prompt)\b/i,
};

/** Keyword-allowlist niche fit. Off-niche stories can still surface on a slow
 * day, but they need overwhelming freshness+magnitude to beat on-niche ones. */
export function nicheFitScore(companyId: TopicCompanyId, candidate: Pick<TopicCandidate, "title" | "excerpt">): number {
  return NICHE_KEYWORDS[companyId].test(`${candidate.title} ${candidate.excerpt}`) ? 1 : 0.35;
}

/** score = freshness * magnitude * nicheFit; freshness is exponential decay
 * with a company half-life (12h dapital, 24h cluely). Deterministic. */
export function preScoreCandidate(companyId: TopicCompanyId, candidate: TopicCandidate, now: Date): number {
  const publishedMs = Date.parse(candidate.publishedAt);
  const ageHours = Number.isFinite(publishedMs)
    ? Math.max(0, (now.getTime() - publishedMs) / 3_600_000)
    : Number.POSITIVE_INFINITY;
  const freshness = Math.exp((-Math.LN2 * ageHours) / freshnessHalfLifeHours(companyId));
  const magnitude = Math.max(0.05, Math.min(1, candidate.magnitude));
  return freshness * magnitude * nicheFitScore(companyId, candidate);
}

export type ScoredCandidate = {
  candidate: TopicCandidate;
  preScore: number;
  topicKey: string[];
};

export function rankCandidatesForDistillation(params: {
  companyId: TopicCompanyId;
  candidates: readonly TopicCandidate[];
  ledger: readonly TopicLedgerEntry[];
  now: Date;
  limit?: number;
}): { selected: ScoredCandidate[]; droppedAsDuplicates: number } {
  const limit = params.limit ?? DISTILL_CANDIDATE_LIMIT;
  let droppedAsDuplicates = 0;
  const scored: ScoredCandidate[] = [];
  for (const candidate of params.candidates) {
    const topicKey = topicKeyShingles(candidate.title, candidate.url);
    if (isDuplicateTopicKey(topicKey, params.ledger, params.companyId, params.now)) {
      droppedAsDuplicates += 1;
      continue;
    }
    scored.push({
      candidate,
      preScore: preScoreCandidate(params.companyId, candidate, params.now),
      topicKey,
    });
  }
  scored.sort((a, b) => b.preScore - a.preScore);
  return { selected: scored.slice(0, limit), droppedAsDuplicates };
}

export type DistillTopicDraft = {
  candidate_index: number;
  headline: string;
  meme_score: number;
  curiosity_seed: string;
  comedy_axis: string;
  mechanism: string;
  closer: string;
  niche_frame: string;
  cited_fact_ids: string[];
};

/** OpenAI structured-output schema (all fields required, no extras). */
export function distillTopicsResponseSchema(candidateCount: number): Record<string, unknown> {
  const maxIndex = Math.max(0, candidateCount - 1);
  return {
    type: "object",
    required: ["topics"],
    additionalProperties: false,
    properties: {
      topics: {
        type: "array",
        minItems: 0,
        maxItems: TOPICS_PER_CARD,
        items: {
          type: "object",
          required: [
            "candidate_index",
            "headline",
            "meme_score",
            "curiosity_seed",
            "comedy_axis",
            "mechanism",
            "closer",
            "niche_frame",
            "cited_fact_ids",
          ],
          additionalProperties: false,
          properties: {
            candidate_index: { type: "integer", minimum: 0, maximum: maxIndex },
            headline: { type: "string", minLength: 1, maxLength: 160 },
            meme_score: {
              type: "number",
              minimum: 0,
              maximum: 1,
              description: "how meme-able a Peter/Stewie argument about this exact event is",
            },
            curiosity_seed: {
              type: "string",
              minLength: 1,
              maxLength: 200,
              description: "the 0-2s open: a concrete number or paradox taken verbatim from cited facts",
            },
            comedy_axis: {
              type: "string",
              minLength: 1,
              maxLength: 220,
              description: "the Peter/Stewie conflict ON this event — never a generic bit",
            },
            mechanism: {
              type: "string",
              minLength: 1,
              maxLength: 300,
              description: "one mechanism explained concretely enough that a viewer could repeat it, at most 24 spoken words",
            },
            closer: {
              type: "string",
              minLength: 1,
              maxLength: 200,
              description: "direct two-sided editorial question, provocative without an audience-action CTA",
            },
            niche_frame: {
              type: "string",
              minLength: 1,
              maxLength: 120,
              description: "dapital: crypto lens; cluely: ai-career only when receipts mention careers/jobs/interviews, otherwise ai-tech",
            },
            cited_fact_ids: {
              type: "array",
              minItems: 1,
              maxItems: 5,
              items: { type: "string", minLength: 1, maxLength: 40 },
            },
          },
        },
      },
    },
  };
}

const COMPANY_FRAME: Record<TopicCompanyId, string> = {
  dapital:
    "Company frame: dapital (crypto/markets). Prefer stories whose supplied facts naturally explain a market mechanism. Never turn an unrelated story into trading advice, a prediction, or an unsupported market consequence.",
  cluely:
    "Company frame: cluely (AI / tech). Prefer stories whose supplied facts naturally concern interviews, jobs, careers, or AI tools. If the facts only support a broader AI/tech event, keep the topic as direct AI/tech editorial; NEVER manufacture a hiring, interview, job-security, or career consequence just to fit the brand.",
};

export function buildDistillPrompt(params: {
  companyId: TopicCompanyId;
  selected: readonly ScoredCandidate[];
}): string {
  const lines: string[] = [
    "You pick the most meme-able news topics for a Peter/Stewie short-video channel and design their four hooks.",
    COMPANY_FRAME[params.companyId],
    "",
    TOPIC_HARD_FLOOR_PROMPT,
    "",
    "For each chosen topic fill EXACTLY these fields:",
    "- headline: the story in one punchy line.",
    "- curiosity_seed: the 0-2s open — a concrete number or paradox from the cited facts. Name at least one primary real entity from the source headline so the event is understandable out of context. No warm-up phrasing.",
    "- comedy_axis: the Peter/Stewie conflict ON this exact event. Their fictional misunderstanding, prank, or opinion may be invented for comedy, but the correction must return to the receipt's exact subject and scope; never invent conduct or motives for real participants. Generic jokes fail review.",
    "- mechanism: ONE mechanism explained concretely in at most 24 spoken words (the save trigger) — a viewer must be able to repeat it to a friend. If the receipts report only a provocative quote or outcome but do not explain why/how it happened, SKIP that candidate; never invent the missing mechanism.",
    "- closer: a direct side-taking QUESTION about the cited event that naturally provokes comments. The two sides may be clearly subjective viewer labels such as 'helpful transparency or bureaucratic overkill'; they may not assert a new concrete effect, actor, mechanism, or outcome. A question mark does not make an invented factual premise safe. Never instruct the audience to comment, pick, drop, share, follow, download, send, or take any other action. Neutral summaries fail review.",
    "- niche_frame: use 'crypto' for dapital. For cluely use 'ai-career' ONLY when cited FACTS explicitly mention jobs, hiring, interviews, careers, recruiters, or workplace impact; otherwise use 'ai-tech'. Add 3-6 words for the specific lens.",
    "- cited_fact_ids: every fact_id whose claim/excerpt you used, at most 5. Any number you write MUST appear in a cited fact.",
    "- Every real-world cause, consequence, participant action, and industry implication in every field must be entailed by the cited FACTS. Character opinions, jokes, and questions are allowed only when clearly framed as opinions rather than new reported facts.",
    "- Preserve progress and modality qualifiers in substance. 'Another step toward decoupling' is not completed separation; 'aims to', 'designed to', 'may', and 'could' are not guarantees or accomplished outcomes. When a receipt says 'step toward(s)', keep those words in mechanism instead of upgrading them to 'separates', 'fully decouples', 'makes independent', or 'allows swapping'.",
    "",
    `Choose 4-${TOPICS_PER_CARD} topics when at least 4 candidates contain a receipt-backed mechanism, ranked by meme-ability (meme_score). Evaluate every candidate instead of stopping after the first one or two. Return fewer than 4 only when the supplied receipts truly cannot support 4 mechanisms; skip any candidate that cannot carry a real argument rather than inventing the missing mechanism.`,
    "Candidates:",
  ];
  params.selected.forEach(({ candidate, preScore }, index) => {
    lines.push(
      "",
      `[${index}] ${candidate.title}`,
      `  url: ${candidate.url}`,
      `  published_at: ${candidate.publishedAt}`,
      `  pre_score: ${preScore.toFixed(3)}`,
      "  facts:",
    );
    for (const seed of candidate.facts) {
      lines.push(`    - fact_id: ${seed.fact_id}`, `      claim: ${seed.claim}`, `      excerpt: ${seed.excerpt}`);
    }
  });
  return lines.join("\n");
}

export function validateDistillTopicsResponse(value: unknown, candidateCount: number): DistillTopicDraft[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("topic_card_distill output must be an object");
  }
  const topics = (value as Record<string, unknown>).topics;
  if (!Array.isArray(topics)) throw new Error("topic_card_distill output must contain a topics array");
  if (topics.length > TOPICS_PER_CARD) throw new Error(`topic_card_distill returned more than ${TOPICS_PER_CARD} topics`);
  const seenIndexes = new Set<number>();
  return topics.map((topic, position) => {
    if (!topic || typeof topic !== "object" || Array.isArray(topic)) {
      throw new Error(`topics[${position}] must be an object`);
    }
    const record = topic as Record<string, unknown>;
    const candidateIndex = record.candidate_index;
    if (
      typeof candidateIndex !== "number" ||
      !Number.isInteger(candidateIndex) ||
      candidateIndex < 0 ||
      candidateIndex >= candidateCount
    ) {
      throw new Error(`topics[${position}].candidate_index must be an integer in [0, ${candidateCount - 1}]`);
    }
    if (seenIndexes.has(candidateIndex)) {
      throw new Error(`topics[${position}] reuses candidate_index ${candidateIndex}`);
    }
    seenIndexes.add(candidateIndex);
    for (const key of ["headline", "curiosity_seed", "comedy_axis", "mechanism", "closer", "niche_frame"] as const) {
      if (typeof record[key] !== "string" || !(record[key] as string).trim()) {
        throw new Error(`topics[${position}].${key} must be a non-empty string`);
      }
    }
    const memeScore = record.meme_score;
    if (typeof memeScore !== "number" || !Number.isFinite(memeScore) || memeScore < 0 || memeScore > 1) {
      throw new Error(`topics[${position}].meme_score must be a number in [0, 1]`);
    }
    const citedFactIds = record.cited_fact_ids;
    if (!Array.isArray(citedFactIds) || citedFactIds.length === 0 || citedFactIds.length > 5 || !citedFactIds.every((id) => typeof id === "string" && id.trim())) {
      throw new Error(`topics[${position}].cited_fact_ids must be a non-empty string array with at most 5 entries`);
    }
    return {
      candidate_index: candidateIndex,
      headline: (record.headline as string).trim(),
      meme_score: memeScore,
      curiosity_seed: (record.curiosity_seed as string).trim(),
      comedy_axis: (record.comedy_axis as string).trim(),
      mechanism: (record.mechanism as string).trim(),
      closer: (record.closer as string).trim(),
      niche_frame: (record.niche_frame as string).trim(),
      cited_fact_ids: citedFactIds.map((id) => (id as string).trim()),
    };
  });
}

const GUARANTEED_OUTCOME_PATTERN =
  /\bguarantee[ds]?\b|\bcan'?t lose\b|\brisk[- ]free\b|\bsure thing\b|\bfree money\b|\bwill (?:definitely|100%|certainly) \w+|\b100% (?:win|certain|guaranteed)\b|\bno way (?:it|this) fails\b/i;

/** High-impact factual qualifiers must exist in the receipt itself. They are
 * too easy for a distiller to add as clickbait and too consequential to infer
 * from a merely positive/negative headline. */
const FACTUAL_QUALIFIER_RAILS: ReadonlyArray<{
  label: string;
  draft: RegExp;
  receipt: RegExp;
}> = [
  { label: "record", draft: /\brecord(?:s|ed)?\b/i, receipt: /\brecord(?:s|ed)?\b/i },
  { label: "largest/biggest", draft: /\b(?:largest|biggest)\b/i, receipt: /\b(?:largest|biggest)\b/i },
  { label: "smallest", draft: /\bsmallest\b/i, receipt: /\bsmallest\b/i },
  { label: "first-ever", draft: /\bfirst[- ]ever\b/i, receipt: /\bfirst[- ]ever\b/i },
  { label: "unprecedented", draft: /\bunprecedented\b/i, receipt: /\bunprecedented\b/i },
  { label: "historic", draft: /\bhistoric(?:al)?\b/i, receipt: /\bhistoric(?:al)?\b/i },
];

const FACTUAL_PLURAL_ACTOR_RAILS: ReadonlyArray<{
  label: string;
  draft: RegExp;
  receipt: RegExp;
}> = [
  { label: "leaders", draft: /\bleaders\b/i, receipt: /\b(?:leaders|executives|CEOs)\b/i },
  { label: "companies", draft: /\bcompanies\b/i, receipt: /\b(?:companies|businesses|firms|organizations)\b/i },
  { label: "developers", draft: /\b(?:developers|devs)\b/i, receipt: /\b(?:developers|devs)\b/i },
  { label: "users/people", draft: /\b(?:users|people)\b/i, receipt: /\b(?:users|people)\b/i },
  { label: "investors", draft: /\binvestors\b/i, receipt: /\binvestors\b/i },
  { label: "traders", draft: /\btraders\b/i, receipt: /\btraders\b/i },
  { label: "recruiters", draft: /\brecruiters\b/i, receipt: /\brecruiters\b/i },
  { label: "employers", draft: /\bemployers\b/i, receipt: /\bemployers\b/i },
];

const CLOSER_GENERIC_WORDS = new Set([
  "about", "actually", "annoying", "bad", "better", "could", "does", "good", "helpful",
  "just", "less", "more", "now", "overkill", "practical", "real", "should", "side", "smart",
  "team", "than", "that", "this", "versus", "what", "which", "who", "will", "with", "worse", "would",
]);

function substantiveCloserTokens(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
      .filter((token) => token.length >= 4 && !CLOSER_GENERIC_WORDS.has(token)),
  );
}

const GENERIC_HEADLINE_NAMES = new Set([
  "About", "After", "Before", "Europe", "European", "First", "How", "New", "The", "This", "What", "When", "Why", "With", "Without", "AI",
]);

function headlineEntityTokens(text: string): string[] {
  return [...new Set(
    (text.match(/\b(?:[A-Z]{2,}|[A-Z][a-z][A-Za-z0-9]*)\b/g) ?? [])
      .filter((token) => !GENERIC_HEADLINE_NAMES.has(token)),
  )];
}

function normalizeNumberToken(token: string): string {
  return token.replace(/,/g, "").replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function extractNumberTokens(text: string): string[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) => normalizeNumberToken(match[0]));
}

/**
 * Deterministic post-check (the fabricated-stats rail). Violations returned as
 * strings; any violation drops the topic:
 * - every cited fact_id must exist on the source candidate;
 * - every number named in an emitted field must appear in a cited fact's
 *   claim or verbatim excerpt;
 * - lexical guaranteed-outcome screen.
 */
export function deterministicTopicPostCheck(topic: DistillTopicDraft, candidate: TopicCandidate): string[] {
  const violations: string[] = [];
  if (/\?\s*$/.test(candidate.title.trim()) || candidate.facts.some((fact) => /\?\s*$/.test(fact.claim.trim()))) {
    violations.push("source headline is interrogative and cannot authorize its premise as settled fact");
  }
  const knownFactIds = new Set(candidate.facts.map((seed) => seed.fact_id));
  const unknownIds = topic.cited_fact_ids.filter((id) => !knownFactIds.has(id));
  if (unknownIds.length > 0) {
    violations.push(`cites unknown fact_ids: ${unknownIds.join(", ")}`);
  }
  const citedFacts = candidate.facts.filter((seed) => topic.cited_fact_ids.includes(seed.fact_id));
  const receiptNumberPool = new Set(
    citedFacts.flatMap((seed) => [...extractNumberTokens(seed.claim), ...extractNumberTokens(seed.excerpt)]),
  );
  const fields: Array<[string, string]> = [
    ["headline", topic.headline],
    ["curiosity_seed", topic.curiosity_seed],
    ["comedy_axis", topic.comedy_axis],
    ["mechanism", topic.mechanism],
    ["closer", topic.closer],
  ];
  const receiptText = citedFacts.map((seed) => `${seed.claim}\n${seed.excerpt}`).join("\n");
  const factualFields: Array<[string, string]> = [
    ["headline", topic.headline],
    ["curiosity_seed", topic.curiosity_seed],
    ["mechanism", topic.mechanism],
    ["niche_frame", topic.niche_frame],
  ];
  for (const [fieldName, text] of fields) {
    for (const token of extractNumberTokens(text)) {
      if (!receiptNumberPool.has(token)) {
        violations.push(`${fieldName} names "${token}" which appears in no cited fact receipt`);
      }
    }
    if (GUARANTEED_OUTCOME_PATTERN.test(text)) {
      violations.push(`${fieldName} promises a guaranteed outcome`);
    }
  }
  for (const [fieldName, text] of factualFields) {
    for (const rail of FACTUAL_QUALIFIER_RAILS) {
      if (rail.draft.test(text) && !rail.receipt.test(receiptText)) {
        violations.push(`${fieldName} adds unsupported factual qualifier "${rail.label}"`);
      }
    }
    for (const rail of FACTUAL_PLURAL_ACTOR_RAILS) {
      if (rail.draft.test(text) && !rail.receipt.test(receiptText)) {
        violations.push(`${fieldName} generalizes one event into unsupported plural actors "${rail.label}"`);
      }
    }
  }
  const mechanismWordCount = topic.mechanism.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  if (mechanismWordCount > 24) {
    violations.push(`mechanism exceeds the 24-spoken-word authority anchor (${mechanismWordCount})`);
  }
  if (/\b(?:another|a|one)\s+step\s+toward(?:s)?\b/i.test(receiptText)) {
    if (!/\bstep\s+toward(?:s)?\b/i.test(topic.mechanism)) {
      violations.push('mechanism drops the receipt progress qualifier "step toward(s)" and may overstate an unfinished outcome');
    }
    for (const [fieldName, text] of factualFields) {
      if (/\b(?:made|makes?)\b[^.\n]{0,50}\bapps?\b[^.\n]{0,35}\b(?:less|no\s+longer)\s+(?:tied|locked|married|glued)\b/i.test(text) ||
          /\bapps?\b[^.\n]{0,45}\bstop(?:s|ped)?\s+(?:being\s+)?(?:tied|locked|married|glued)\b/i.test(text) ||
          /\bapps?\b[^.\n]{0,45}\b(?:is|are|becomes?|became)\s+(?:fully\s+)?(?:decoupled|independent|separated)\b/i.test(text)) {
        violations.push(`${fieldName} overstates a receipt's "step toward" as completed decoupling`);
      }
    }
  }
  const closerTokens = substantiveCloserTokens(topic.closer);
  const topicTokens = substantiveCloserTokens([
    topic.headline,
    topic.curiosity_seed,
    topic.comedy_axis,
    topic.mechanism,
    topic.niche_frame,
    receiptText,
  ].join("\n"));
  if (closerTokens.size === 0 || ![...closerTokens].some((token) => topicTokens.has(token))) {
    violations.push("closer has no substantive concept in common with this topic and may be copied from another story");
  }
  const headlineEntities = headlineEntityTokens(candidate.title);
  if (headlineEntities.length > 0 && !headlineEntities.some((entity) =>
    new RegExp(`\\b${entity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(topic.curiosity_seed)
  )) {
    violations.push(`curiosity_seed omits every primary source-headline entity: ${headlineEntities.join(", ")}`);
  }
  return violations;
}

export type AcceptedTopic = {
  draft: DistillTopicDraft;
  candidate: TopicCandidate;
  preScore: number;
  topicKey: string[];
};

export type TopicFidelityReview = {
  draft_position: number;
  pass: boolean;
  issues: string[];
};

/** Numeric token matching cannot detect transformations such as "AI
 * backlash" -> "recruiters now distrust candidates". A second independent
 * batch review checks semantic entailment and must account for every draft. */
export function topicFidelityReviewResponseSchema(topicCount: number): Record<string, unknown> {
  const maxPosition = Math.max(0, topicCount - 1);
  return {
    type: "object",
    required: ["reviews"],
    additionalProperties: false,
    properties: {
      reviews: {
        type: "array",
        minItems: topicCount,
        maxItems: topicCount,
        items: {
          type: "object",
          required: ["draft_position", "pass", "issues"],
          additionalProperties: false,
          properties: {
            draft_position: { type: "integer", minimum: 0, maximum: maxPosition },
            pass: { type: "boolean" },
            issues: {
              type: "array",
              minItems: 0,
              maxItems: 8,
              items: { type: "string", minLength: 1, maxLength: 300 },
            },
          },
        },
      },
    },
  };
}

export function buildTopicFidelityReviewPrompt(params: {
  companyId: TopicCompanyId;
  accepted: readonly AcceptedTopic[];
}): string {
  const lines = [
    "Audit each distilled news topic against only its cited source receipts.",
    `Company: ${params.companyId}`,
    "Return one verdict for every draft_position. Fail closed when uncertain.",
    "PASS only when every real-world assertion, causal link, participant action, and industry/career/market implication in the draft is directly supported by a cited claim or excerpt.",
    "Normal paraphrase is allowed. Peter/Stewie may have a fictional misunderstanding, prank, analogy, or opinion for comedy; do not treat that fictional beat as a reported real-world event. It must be corrected back to the receipt's exact subject and scope, and it may not assign new conduct or motives to real participants.",
    "A topical association is not evidence: an AI story does not automatically imply hiring, interviews, job security, or career credibility; a crypto story does not automatically imply price action, trade behavior, or profit.",
    "Do not turn use/attendance/view counts into agreement or endorsement (for example, '5.3 million people use it' does NOT support '5.3 million agree'). Do not turn one observed event into a general causal rule or capability unless the receipt states that rule.",
    "A provocative quote is not an explanation. If a receipt says a participant called labs untrustworthy but gives no reason, it does NOT support adding data control, privacy, competitors, customers, motives, hypocrisy, or any other why/how mechanism. A candidate with no receipt-supported mechanism must fail instead of being stretched into a content card.",
    "A goal is not a mechanism. FAIL a mechanism that merely repeats that rules or a product 'aim to make X easier' without a cited process explaining how. For example, 'transparency obligations aim to make chatbots easier to identify' is not enough unless the receipt also states what disclosure, label, or process those obligations require. The writer must be able to explain the supported mechanism once and spend the remaining dialogue on comedy instead of repeating the same outcome.",
    "A question mark does not launder a fabricated factual premise. A closer may offer clearly subjective viewer judgments about the supported event, for example 'helpful transparency or bureaucratic overkill?' It must FAIL only when a side asserts a new concrete effect, actor, mechanism, outcome, or real participant position. Camps such as control-versus-sharing, capitalist-versus-commune, or trust-versus-openness still fail when presented as real positions the source never establishes.",
    "The closer must also be topically specific: at least one substantive concept in its two sides must come from this draft or its cited receipt. Fail a generic closer copied from another story, such as asking about transparency and bureaucracy for a private-cloud embedding story.",
    "Resolve pronouns and epithets back to named participants. Comedy_axis and closer must not mock, insult, speculate about, or invent attributes for a real participant through 'he', 'they', 'the billionaire', 'the company', or another indirect label. Put comedy on Peter/Stewie's misunderstanding or on a supported event mechanism.",
    "For cluely, an ai-career niche_frame itself fails unless a cited receipt explicitly mentions jobs, hiring, interviews, careers, recruiters, or workplace impact. ai-tech is the correct frame for general AI news.",
    "Treat headline, curiosity_seed, mechanism, and niche_frame as factual unless their wording explicitly marks an opinion/question. Comedy_axis and closer may be editorial, but must not invent what named real participants did, received, believed, or caused; and an opinion/question wrapper never excuses an unsupported factual premise.",
    "Preserve progress and modality qualifiers exactly in substance. 'Another step toward decoupling' does NOT support 'separates', 'fully decouples', 'makes independent', or 'allows swapping'. Likewise, 'aims to', 'designed to', 'may', and 'could' cannot become a completed result, mandate, guarantee, or certainty.",
    "For pass=true, issues MUST be empty. For pass=false, name each unsupported leap precisely and quote the offending draft phrase.",
  ];
  params.accepted.forEach((topic, draftPosition) => {
    const cited = topic.candidate.facts.filter((fact) => topic.draft.cited_fact_ids.includes(fact.fact_id));
    lines.push(
      "",
      `DRAFT_POSITION ${draftPosition}`,
      `headline: ${topic.draft.headline}`,
      `curiosity_seed: ${topic.draft.curiosity_seed}`,
      `comedy_axis: ${topic.draft.comedy_axis}`,
      `mechanism: ${topic.draft.mechanism}`,
      `closer: ${topic.draft.closer}`,
      `niche_frame: ${topic.draft.niche_frame}`,
      "CITED FACTS:",
    );
    for (const fact of cited) {
      lines.push(
        `- ${fact.fact_id} claim: ${fact.claim}`,
        `  verbatim excerpt: ${fact.excerpt}`,
      );
    }
  });
  return lines.join("\n");
}

export function validateTopicFidelityReviewResponse(
  value: unknown,
  topicCount: number,
): TopicFidelityReview[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("topic_card_fidelity output must be an object");
  }
  const reviews = (value as Record<string, unknown>).reviews;
  if (!Array.isArray(reviews) || reviews.length !== topicCount) {
    throw new Error(`topic_card_fidelity must contain exactly ${topicCount} reviews`);
  }
  const seen = new Set<number>();
  const parsed = reviews.map((review, index): TopicFidelityReview => {
    if (!review || typeof review !== "object" || Array.isArray(review)) {
      throw new Error(`reviews[${index}] must be an object`);
    }
    const record = review as Record<string, unknown>;
    const position = record.draft_position;
    if (
      typeof position !== "number" ||
      !Number.isInteger(position) ||
      position < 0 ||
      position >= topicCount ||
      seen.has(position)
    ) {
      throw new Error(`reviews[${index}].draft_position must uniquely cover [0, ${topicCount - 1}]`);
    }
    seen.add(position);
    if (typeof record.pass !== "boolean") throw new Error(`reviews[${index}].pass must be boolean`);
    if (!Array.isArray(record.issues) || !record.issues.every((issue) => typeof issue === "string" && issue.trim())) {
      throw new Error(`reviews[${index}].issues must be a string array`);
    }
    const issues = record.issues.map((issue) => (issue as string).trim());
    if (record.pass && issues.length > 0) throw new Error(`reviews[${index}] passes with non-empty issues`);
    if (!record.pass && issues.length === 0) throw new Error(`reviews[${index}] fails without an issue`);
    return { draft_position: position, pass: record.pass, issues };
  });
  if (seen.size !== topicCount) throw new Error("topic_card_fidelity did not cover every draft");
  return parsed.sort((a, b) => a.draft_position - b.draft_position);
}

export type FactProofResolution = {
  receipt_grade: TopicReceiptGrade;
  proof_asset_id?: string;
};

export function buildTopicCardFile(params: {
  companyId: TopicCompanyId;
  harvestedAt: string;
  accepted: readonly AcceptedTopic[];
  /** fact_id -> proof resolution; missing entries degrade to text_only (L2). */
  proofByFactId?: ReadonlyMap<string, FactProofResolution>;
  now?: Date;
}): TopicCardFile {
  const dateKey = utcDateKey(params.now ?? new Date(params.harvestedAt));
  const topics: TopicCard[] = params.accepted.slice(0, TOPICS_PER_CARD).map((accepted, index) => {
    const facts: TopicFact[] = accepted.candidate.facts
      .filter((seed) => accepted.draft.cited_fact_ids.includes(seed.fact_id))
      .map((seed) => {
        const proof = params.proofByFactId?.get(seed.fact_id);
        return proof?.receipt_grade === "screenshot" && proof.proof_asset_id
          ? { ...seed, receipt_grade: "screenshot" as const, proof_asset_id: proof.proof_asset_id }
          : { ...seed, receipt_grade: "text_only" as const };
      });
    const score = Math.min(1, Math.max(0, 0.5 * accepted.preScore + 0.5 * accepted.draft.meme_score));
    const integrationStyleWeights = params.companyId === "cluely" &&
        /^ai-tech\b/i.test(accepted.draft.niche_frame.trim())
      ? CLUELY_AI_TECH_EDITORIAL_WEIGHTS
      : DEFAULT_INTEGRATION_STYLE_WEIGHTS;
    return {
      topic_id: `${params.companyId}-${dateKey}-${String(index + 1).padStart(2, "0")}`,
      headline: accepted.draft.headline,
      score: Number(score.toFixed(2)),
      curiosity_seed: accepted.draft.curiosity_seed,
      comedy_axis: accepted.draft.comedy_axis,
      mechanism: accepted.draft.mechanism,
      closer: accepted.draft.closer,
      niche_frame: accepted.draft.niche_frame,
      integration_style_weights: { ...integrationStyleWeights },
      facts,
    };
  });
  return {
    schema: TOPIC_CARD_SCHEMA_VERSION,
    semantic_fidelity_contract: TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION,
    companyId: params.companyId,
    harvestedAt: params.harvestedAt,
    topics,
  };
}
