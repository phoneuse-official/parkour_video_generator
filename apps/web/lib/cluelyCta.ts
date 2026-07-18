import { deterministicCtaIndex } from "@/lib/dapitalCta";

// Cluely mirror of dapitalCta: every fallback closer must ask for a comment
// of the CURRENT primary approved token (defaultCtaTokens lists CALL first;
// the legacy CLUELY token is retained only so cached golden-v1 contracts stay
// bindable) and promise the live-call checklist — the canonical Cluely CTA
// semantics. Variety lives in the tail only; selection is deterministic per
// script so re-generation is stable and a batch spreads evenly across the
// variants.
const CLUELY_CTA_TAILS = ["", " today", " right now", " before your next call"] as const;

export function cluelyCtaTemplates(token: string): string[] {
  return CLUELY_CTA_TAILS.map(
    (tail) => `Comment ${token} and I'll send you the live-call checklist${tail}.`,
  );
}

export function pickCluelyCta(token: string, seedText: string): string {
  const templates = cluelyCtaTemplates(token);
  return templates[deterministicCtaIndex(seedText, templates.length)];
}
