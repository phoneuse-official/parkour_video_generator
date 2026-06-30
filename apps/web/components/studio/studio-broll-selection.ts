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

export function isOpeningSpeedMemeCandidate(candidate: StudioBrollCandidate): boolean {
  if (candidate.type !== "meme") {
    return false;
  }
  if (!/\bauto-eligible selected speed meme\b/i.test(candidate.note ?? "")) {
    return false;
  }
  const haystack = [
    candidate.title,
    candidate.evidenceText ?? "",
    candidate.attributionSource ?? "",
    candidate.sourceUrl ?? "",
  ].join(" ");
  return /\b(?:selected\s+hook\s+meme|hook\s+meme\s+pool|speed\s*meme|fast\s+reaction\s+speed\s*meme|speed\s+reaction)\b/i.test(haystack);
}

export type AutoAttachDecision = {
  eligible: boolean;
  score: number;
  semanticHits: number;
  reason: string;
};

function hasConcreteGeneratedVisualSignal(slot: StudioVisualSlot): boolean {
  const text = `${slot.scriptText} ${slot.query}`;
  return /\b(?:github|linkedin|reddit|x\.com|website|post|repo|tool|dashboard|job board|official|source|report|study|data|salary|revenue|compensation|pricing|price|chart|graph|survey|screen|cursor|keyboard|code editor|terminal|app|phone|browser|calendar|alarm|bed|water bottle|coffee|email|spreadsheet|table|interviewcoder|interview|interviewer|live round|coding round|technical round|leetcode|edge cases?|complexity|tradeoffs?|approach|explain|explaining|structure|steps|backup brain|timer|clock|meeting|call|calls|video call|boss|manager|client|sales|answer|context|freeze|freezing|pressure|cluely|offer|offers|underlevel(?:ed)?|leveling|equity|bonus|base|total comp|recruiter|negotiation|levels?\.?fyi|\$|\d+|percent|%)\b/i.test(text);
}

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
  if (slot.timingHint === "opening") {
    const isAllowedOpeningVisual = candidate.type === "hook_graphic" || isOpeningSpeedMemeCandidate(candidate);
    if (!isAllowedOpeningVisual) {
      return {
        eligible: false,
        score,
        semanticHits,
        reason: candidate.type === "meme" ? "ordinary meme blocked for hook" : "not a hook visual",
      };
    }
    const minScore = slot.timingHint === "opening" ? Math.max(MIN_AUTO_ATTACH_SCORE, 88) : MIN_AUTO_ATTACH_SCORE;
    return {
      eligible: score >= minScore,
      score,
      semanticHits,
      reason: score >= minScore
        ? "hook fit"
        : "score too low",
    };
  }
  if (slot.timingHint === "meme" || slot.timingHint === "reaction") {
    return {
      eligible: score >= MIN_AUTO_ATTACH_SCORE,
      score,
      semanticHits,
      reason: score >= MIN_AUTO_ATTACH_SCORE ? "reaction fit" : "score too low",
    };
  }
  if (candidate.type === "meme") {
    return {
      eligible: false,
      score,
      semanticHits,
      reason: "meme blocked for non-reaction line",
    };
  }
  if (
    candidate.aiGenerated &&
    (candidate.type === "ai_image" || candidate.type === "ai_video" || candidate.type === "hook_graphic") &&
    (slot.timingHint === "explain" || slot.timingHint === "cta")
  ) {
    if (candidate.type === "ai_image" && !hasConcreteGeneratedVisualSignal(slot)) {
      return {
        eligible: false,
        score,
        semanticHits,
        reason: "abstract generated visual blocked",
      };
    }
    return {
      eligible: score >= MIN_AUTO_ATTACH_SCORE,
      score,
      semanticHits,
      reason: score >= MIN_AUTO_ATTACH_SCORE ? "generated visual fit" : "score too low",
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

export function bestRenderableFallbackCandidate(slot: StudioVisualSlot): StudioBrollCandidate | undefined {
  if (slot.timingHint !== "meme" && slot.timingHint !== "reaction") {
    return undefined;
  }
  return [...slot.candidates]
    .filter((candidate) =>
      candidate.type === "meme" &&
      candidate.provider === "manual" &&
      !candidate.url.startsWith("card://") &&
      !/\.svg(?:$|[?#])/i.test(candidate.url) &&
      (!candidate.status || candidate.status === "ready")
    )
    .sort((left, right) => candidateAutoScore(slot, right) - candidateAutoScore(slot, left))[0];
}
