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

export function canAutoAttach(slot: StudioVisualSlot, candidate: StudioBrollCandidate): boolean {
  if (candidate.url.startsWith("card://") || (candidate.status && candidate.status !== "ready")) {
    return false;
  }
  if (slot.timingHint === "meme" || slot.timingHint === "reaction") {
    return candidateAutoScore(slot, candidate) >= MIN_AUTO_ATTACH_SCORE;
  }
  return semanticOverlap(slot, candidate) > 0 && candidateAutoScore(slot, candidate) >= MIN_AUTO_ATTACH_SCORE;
}

export function bestReadyCandidate(slot: StudioVisualSlot): StudioBrollCandidate | undefined {
  return [...slot.candidates]
    .filter((candidate) => canAutoAttach(slot, candidate))
    .sort((left, right) => candidateAutoScore(slot, right) - candidateAutoScore(slot, left))[0];
}
