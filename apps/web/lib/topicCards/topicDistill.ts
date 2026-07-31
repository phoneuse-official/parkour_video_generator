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

/** Matches the design example; authoring may override via env at draw time. */
export const DEFAULT_INTEGRATION_STYLE_WEIGHTS: TopicIntegrationStyleWeights = {
  receipt: 0.4,
  cameo: 0.25,
  punchline: 0.2,
  none: 0.15,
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
              description: "one mechanism explained concretely enough that a viewer could repeat it",
            },
            closer: {
              type: "string",
              minLength: 1,
              maxLength: 200,
              description: "side-taking closer naming two sides, built to provoke comments",
            },
            niche_frame: { type: "string", minLength: 1, maxLength: 120 },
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
    "Company frame: dapital (crypto/markets). Angle everything through what a retail crypto viewer should understand about the move — never advice, never predictions.",
  cluely:
    "Company frame: cluely (AI / tech careers). Frame every story through interviews, jobs, or AI tools — what it means for someone trying to get hired or stay hired.",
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
    "- curiosity_seed: the 0-2s open — a concrete number or paradox from the cited facts. No warm-up phrasing.",
    "- comedy_axis: the Peter/Stewie conflict ON this exact event (who believes what, why they clash). Generic jokes fail review.",
    "- mechanism: ONE mechanism explained concretely (the save trigger) — a viewer must be able to repeat it to a friend.",
    "- closer: a side-taking closer that names two sides and provokes comments. Neutral summaries fail review.",
    "- niche_frame: 'crypto' framing for dapital, 'ai-career' framing for cluely, plus 3-6 words of the specific lens.",
    "- cited_fact_ids: every fact_id whose claim/excerpt you used, at most 5. Any number you write MUST appear in a cited fact.",
    "",
    `Choose at most ${TOPICS_PER_CARD} topics, ranked by meme-ability (meme_score). Skip candidates that cannot carry a real argument.`,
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
  return violations;
}

export type AcceptedTopic = {
  draft: DistillTopicDraft;
  candidate: TopicCandidate;
  preScore: number;
  topicKey: string[];
};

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
    return {
      topic_id: `${params.companyId}-${dateKey}-${String(index + 1).padStart(2, "0")}`,
      headline: accepted.draft.headline,
      score: Number(score.toFixed(2)),
      curiosity_seed: accepted.draft.curiosity_seed,
      comedy_axis: accepted.draft.comedy_axis,
      mechanism: accepted.draft.mechanism,
      closer: accepted.draft.closer,
      niche_frame: accepted.draft.niche_frame,
      integration_style_weights: { ...DEFAULT_INTEGRATION_STYLE_WEIGHTS },
      facts,
    };
  });
  return {
    schema: TOPIC_CARD_SCHEMA_VERSION,
    companyId: params.companyId,
    harvestedAt: params.harvestedAt,
    topics,
  };
}
