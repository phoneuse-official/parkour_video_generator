// Operator rule: every dapital closer must contain the literal phrase
// "I'll send you the best way to hop on" (client-approved CTA semantics).
// Variety lives in the tail only; selection is deterministic per script so
// re-generation is stable and a batch spreads evenly across the variants.
const DAPITAL_CTA_TAILS = ["", " today", " right now", " early"] as const;

export function dapitalCtaTemplates(token: string): string[] {
  return DAPITAL_CTA_TAILS.map(
    (tail) => `Comment ${token} and I'll send you the best way to hop on${tail}.`,
  );
}

export function deterministicCtaIndex(seedText: string, length: number): number {
  if (length <= 0) return 0;
  let hash = 0;
  for (let index = 0; index < seedText.length; index += 1) {
    hash = ((hash * 31) + seedText.charCodeAt(index)) >>> 0;
  }
  return hash % length;
}

export function pickDapitalCta(token: string, seedText: string): string {
  const templates = dapitalCtaTemplates(token);
  return templates[deterministicCtaIndex(seedText, templates.length)];
}
