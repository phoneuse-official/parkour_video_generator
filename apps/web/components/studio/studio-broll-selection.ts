import type { StudioBrollCandidate, StudioVisualSlot } from "@/lib/studioBrollTypes";

export const MIN_AUTO_ATTACH_SCORE = 72;

const STOP_WORDS = new Set([
  "about",
  "after",
  "before",
  "below",
  "because",
  "could",
  "from",
  "gets",
  "have",
  "just",
  "like",
  "need",
  "only",
  "still",
  "that",
  "their",
  "there",
  "they",
  "this",
  "through",
  "with",
  "your",
]);

export function relevanceTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && !STOP_WORDS.has(token));
}

export function semanticOverlap(slot: StudioVisualSlot, candidate: StudioBrollCandidate): number {
  const slotTokens = new Set(relevanceTokens(`${slot.scriptText} ${slot.query}`));
  if (slotTokens.size === 0) {
    return 0;
  }
  const candidateTokens = new Set(relevanceTokens([
    candidate.title,
    candidate.evidenceText ?? "",
    candidate.sourceUrl ?? "",
    candidate.attributionSource ?? "",
  ].join(" ")));
  let hits = 0;
  for (const token of slotTokens) {
    if (candidateTokens.has(token)) {
      hits++;
    }
  }
  return hits;
}

export function candidateAutoScore(slot: StudioVisualSlot, candidate: StudioBrollCandidate): number {
  return candidate.relevanceScore +
    (candidate.memeScore ?? 0) * 0.25 +
    (candidate.freshnessScore ?? 0) * 0.1 +
    semanticOverlap(slot, candidate) * 8;
}

export type AutoAttachDecision = {
  eligible: boolean;
  score: number;
  semanticHits: number;
  reason: string;
};

export function autoAttachDecision(slot: StudioVisualSlot, candidate: StudioBrollCandidate): AutoAttachDecision {
  const score = candidateAutoScore(slot, candidate);
  const semanticHits = semanticOverlap(slot, candidate);
  if (candidate.url.startsWith("card://") || /\.svg(?:$|[?#])/i.test(candidate.url) || (candidate.status && candidate.status !== "ready")) {
    return {
      eligible: false,
      score,
      semanticHits,
      reason: candidate.status && candidate.status !== "ready"
        ? "not render-ready"
        : candidate.url.startsWith("card://")
          ? "source card only"
          : "svg b-roll blocked",
    };
  }
  if (candidate.type === "proof" && slot.timingHint !== "proof") {
    const hasProofSignal = /\b(github|linkedin|reddit|x\.com|website|post|repo|tool|dashboard|job board|official|source|report|study|data|salary|revenue|compensation|pricing|price|chart|graph|survey|\$|percent|%)\b/i.test(`${slot.scriptText} ${slot.query}`);
    if (!hasProofSignal) {
      return {
        eligible: false,
        score,
        semanticHits,
        reason: "not a proof line",
      };
    }
  }
  if (
    slot.timingHint === "meme" ||
    slot.timingHint === "reaction" ||
    (slot.timingHint === "opening" && (candidate.type === "hook_graphic" || candidate.type === "meme"))
  ) {
    const minScore = slot.timingHint === "opening" ? Math.max(MIN_AUTO_ATTACH_SCORE, 88) : MIN_AUTO_ATTACH_SCORE;
    return {
      eligible: score >= minScore,
      score,
      semanticHits,
      reason: score >= minScore
        ? slot.timingHint === "opening" ? "hook fit" : "reaction fit"
        : "score too low",
    };
  }
  if (candidate.type === "meme" && candidate.provider !== "manual" && semanticHits < 2) {
    return {
      eligible: false,
      score,
      semanticHits,
      reason: "weak remote meme match",
    };
  }
  if (candidate.type === "meme" && candidate.provider === "manual" && score >= 78) {
    return {
      eligible: true,
      score,
      semanticHits,
      reason: semanticHits > 0 ? "line match" : "local fallback",
    };
  }
  if (semanticHits === 0) {
    return {
      eligible: false,
      score,
      semanticHits,
      reason: "no line match",
    };
  }
  return {
    eligible: score >= MIN_AUTO_ATTACH_SCORE,
    score,
    semanticHits,
    reason: score >= MIN_AUTO_ATTACH_SCORE ? "line match" : "score too low",
  };
}

export function canAutoAttach(slot: StudioVisualSlot, candidate: StudioBrollCandidate): boolean {
  return autoAttachDecision(slot, candidate).eligible;
}

export function bestReadyCandidate(slot: StudioVisualSlot): StudioBrollCandidate | undefined {
  return [...slot.candidates]
    .filter((candidate) => canAutoAttach(slot, candidate))
    .sort((left, right) => candidateAutoScore(slot, right) - candidateAutoScore(slot, left))[0];
}
