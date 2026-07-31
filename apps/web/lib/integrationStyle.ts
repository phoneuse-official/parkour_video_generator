/**
 * integration_style — topic-card pipeline component C
 * (docs/selfimprove/topic-card-design.md §5).
 *
 * A per-script brand-integration style chosen at authoring time:
 *   - "receipt"   — the info came from the product feed;
 *   - "cameo"     — the tool appears mid-argument;
 *   - "punchline" — one-tap way at the end;
 *   - "none"      — no ad (account-health mix).
 *
 * Everything here is flag-gated by PARKOURFORGE_TOPIC_CARDS at the call
 * sites: when the flag is unset/"0" no style is ever drawn or persisted, no
 * request field is emitted, and every downstream surface stays byte-identical
 * to today (design L0). The draw is seeded by
 * sha1(companyId : scriptNumber : UTC day) so re-runs of the same script
 * number on the same day reproduce the same style.
 *
 * Deliberately runtime-light (no "server-only", no GENERATED_DIR modules) so
 * the node:test suite can import it directly.
 */

import { createHash } from "node:crypto";

import { excludePausedBrandHardAds } from "@/lib/activeHardAds";

export const INTEGRATION_STYLES = ["receipt", "cameo", "punchline", "none"] as const;

export type IntegrationStyle = (typeof INTEGRATION_STYLES)[number];

export type IntegrationStyleWeights = Record<IntegrationStyle, number>;

/** Design §5 default mix: receipt:0.35,cameo:0.25,punchline:0.25,none:0.15. */
export const DEFAULT_INTEGRATION_STYLE_WEIGHTS: IntegrationStyleWeights = {
  receipt: 0.35,
  cameo: 0.25,
  punchline: 0.25,
  none: 0.15,
};

/** PARKOURFORGE_TOPIC_CARDS master flag (design L0): unset/empty/"0" keeps
 * today's behavior byte-identical at every touchpoint. */
export function isTopicCardsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const value = (env.PARKOURFORGE_TOPIC_CARDS ?? "").trim();
  return value !== "" && value !== "0";
}

export function parseIntegrationStyle(value: unknown): IntegrationStyle | null {
  return typeof value === "string" &&
    (INTEGRATION_STYLES as readonly string[]).includes(value.trim())
    ? (value.trim() as IntegrationStyle)
    : null;
}

/** Env var carrying the per-company weights override, e.g.
 * PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_DAPITAL=receipt:0.4,cameo:0.25,punchline:0.2,none:0.15 */
export function integrationStyleWeightsEnvKey(companyId: string): string {
  const slug = companyId.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return `PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_${slug}`;
}

/** Parses "receipt:0.35,cameo:0.25,punchline:0.25,none:0.15". Unknown style
 * names, non-finite/negative values, duplicates, or an all-zero mix make the
 * whole string invalid (null) so the caller falls back — a typo must never
 * silently zero a style out of production. Styles omitted from a valid string
 * get weight 0. */
export function parseIntegrationStyleWeights(
  raw: string | undefined | null,
): IntegrationStyleWeights | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const weights: Partial<Record<IntegrationStyle, number>> = {};
  for (const part of text.split(",")) {
    const [name, value, ...rest] = part.split(":").map((item) => item.trim());
    const style = parseIntegrationStyle(name);
    const weight = Number(value);
    if (!style || rest.length > 0 || value === "" || value === undefined ||
      !Number.isFinite(weight) || weight < 0 || weights[style] !== undefined) {
      return null;
    }
    weights[style] = weight;
  }
  const complete = Object.fromEntries(
    INTEGRATION_STYLES.map((style) => [style, weights[style] ?? 0]),
  ) as IntegrationStyleWeights;
  return INTEGRATION_STYLES.some((style) => complete[style] > 0) ? complete : null;
}

/** Validates a topic card's integration_style_weights object (design §1
 * schema). Same posture as the env parser: any invalid entry rejects the
 * whole object so the card cannot half-apply. */
export function normalizeIntegrationStyleWeights(
  value: unknown,
): IntegrationStyleWeights | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const weights: Partial<Record<IntegrationStyle, number>> = {};
  for (const [name, raw] of Object.entries(record)) {
    const style = parseIntegrationStyle(name);
    if (!style || typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
    weights[style] = raw;
  }
  const complete = Object.fromEntries(
    INTEGRATION_STYLES.map((style) => [style, weights[style] ?? 0]),
  ) as IntegrationStyleWeights;
  return INTEGRATION_STYLES.some((style) => complete[style] > 0) ? complete : null;
}

/** Precedence (design §5): card weights when valid, else the per-company env
 * override, else the compiled-in default mix. */
export function resolveIntegrationStyleWeights(params: {
  companyId: string;
  /** Raw env capture (A10: read once at boot, passed down explicitly). */
  env?: Record<string, string | undefined>;
  /** The topic card's integration_style_weights, when a card is bound. */
  cardWeights?: unknown;
}): IntegrationStyleWeights {
  return normalizeIntegrationStyleWeights(params.cardWeights) ??
    parseIntegrationStyleWeights(
      params.env?.[integrationStyleWeightsEnvKey(params.companyId)],
    ) ??
    DEFAULT_INTEGRATION_STYLE_WEIGHTS;
}

/**
 * Deterministic weighted draw, seeded by
 * sha1(`${companyId}:${scriptNumber}:${utcDayKey}`) (design §5) — re-running
 * the same script number on the same UTC day always reproduces the same
 * style. The first 6 digest bytes become a fraction in [0, 1) walked over the
 * cumulative weights in INTEGRATION_STYLES order.
 */
export function selectIntegrationStyle(params: {
  companyId: string;
  scriptNumber: number;
  /** Bare UTC day, YYYY-MM-DD (the job row's batch_day_key shape). */
  utcDayKey: string;
  weights?: IntegrationStyleWeights;
}): IntegrationStyle {
  const weights = params.weights ?? DEFAULT_INTEGRATION_STYLE_WEIGHTS;
  const total = INTEGRATION_STYLES.reduce(
    (sum, style) => sum + Math.max(0, weights[style] ?? 0),
    0,
  );
  if (!(total > 0)) return "none";
  const digest = createHash("sha1")
    .update(`${params.companyId}:${params.scriptNumber}:${params.utcDayKey}`)
    .digest();
  const fraction = digest.readUIntBE(0, 6) / 2 ** 48;
  let cumulative = 0;
  for (const style of INTEGRATION_STYLES) {
    cumulative += Math.max(0, weights[style] ?? 0) / total;
    if (fraction < cumulative) return style;
  }
  // Floating-point tail guard: the last positive-weight style wins.
  for (let index = INTEGRATION_STYLES.length - 1; index >= 0; index -= 1) {
    if ((weights[INTEGRATION_STYLES[index]] ?? 0) > 0) return INTEGRATION_STYLES[index];
  }
  return "none";
}

/** The §5 append gate: only receipt|cameo|punchline may carry a hard ad.
 * "none" AND any absent/unknown value (every pre-flag contract) return false,
 * which preserves today's exclusive behavior of sending no hardAdId. */
export function integrationStyleAllowsHardAd(value: unknown): boolean {
  const style = parseIntegrationStyle(value);
  return style === "receipt" || style === "cameo" || style === "punchline";
}

/** Minimal hard-ad projection the gate needs (videoWorkerApi HardAd shape). */
export type ActiveHardAdCandidate = {
  id: string;
  enabled?: boolean;
  brand?: string;
  label?: string;
};

function hardAdMatchesCompany(ad: ActiveHardAdCandidate, companyId: string): boolean {
  const tokens = `${ad.brand ?? ""} ${ad.label ?? ""}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.includes(companyId);
}

/**
 * Request-side hard-ad resolution (design §5): a hard ad id is returned ONLY
 * when the contract's integration style is receipt|cameo|punchline AND the
 * company has an active hard ad — enabled, not a paused brand
 * (excludePausedBrandHardAds), and brand/label-matched to the company. Every
 * other case (style "none", legacy contracts without a style, no ad list, no
 * match) returns null so the generate request stays byte-identical to today.
 */
export function resolveIntegrationStyleHardAdId(params: {
  companyId: string;
  integrationStyle: unknown;
  hardAds: readonly ActiveHardAdCandidate[] | undefined;
}): string | null {
  if (!integrationStyleAllowsHardAd(params.integrationStyle)) return null;
  const companyId = params.companyId.trim().toLowerCase();
  if (!companyId) return null;
  const active = excludePausedBrandHardAds(
    (params.hardAds ?? []).filter((ad) => ad.id && ad.enabled !== false),
  );
  return active.find((ad) => hardAdMatchesCompany(ad, companyId))?.id ?? null;
}
