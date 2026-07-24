import { deterministicCtaIndex } from "@/lib/dapitalCta";

// Cluely mirror of dapitalCta: every closer must ask for a comment of the
// CURRENT primary approved token (defaultCtaTokens lists CALL first; the
// legacy CLUELY token is retained only so cached golden-v1 contracts stay
// bindable) and must contain the literal client-approved phrase "I'll send you
// the best way to hop on" — the same CTA semantics dapital uses (operator rule
// 2026-07-24; the previous live-call-checklist promise was off-brand). Variety
// lives in the tail only; selection is deterministic per script so
// re-generation is stable and a batch spreads evenly across the variants.
// Tails stay short: the CTA shape gate caps the closer at 14 spoken words and
// the "best way to hop on" body already uses 12.
const CLUELY_CTA_TAILS = ["", " today", " right now", " early"] as const;

export function cluelyCtaTemplates(token: string): string[] {
  return CLUELY_CTA_TAILS.map(
    (tail) => `Comment ${token} and I'll send you the best way to hop on${tail}.`,
  );
}

export function pickCluelyCta(token: string, seedText: string): string {
  const templates = cluelyCtaTemplates(token);
  return templates[deterministicCtaIndex(seedText, templates.length)];
}
