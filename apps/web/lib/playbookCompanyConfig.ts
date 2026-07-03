import "server-only";

import {
  getCompanyConfig,
  type CompanyConfig,
  type CompanyId,
} from "@/config/brand";
import { loadBrandPlaybook, type BrandPlaybook } from "@/lib/brandPlaybook";

/**
 * Playbook-derived company configs: new companies onboard with a playbook
 * JSON only, so they have no hand-written entry in config/brand.ts. This
 * synthesizes the minimal CompanyConfig that script generation needs
 * (required strings non-empty, required arrays valid-but-empty, generic
 * guardrails) so the production path does not crash. Hand-written configs
 * always win — legacy companies are untouched.
 */

const configCache = new Map<string, CompanyConfig>();

function companyConfigFromPlaybook(playbook: BrandPlaybook): CompanyConfig {
  const cached = configCache.get(playbook.companyId);
  if (cached) {
    return cached;
  }
  const name = playbook.displayName;
  const mentionAliases = playbook.brandMentionPattern
    .split("|")
    .map((alias) => alias.trim())
    .filter(Boolean);
  const config: CompanyConfig = {
    // Playbook company ids live outside the hand-written CompanyId union by
    // design (zero-code onboarding); the cast lets them flow through the
    // existing prop/config plumbing as plain strings.
    id: playbook.companyId as CompanyId,
    playbookDerived: true,
    name,
    mentionAliases: mentionAliases.length > 0 ? mentionAliases : [name],
    defaultAuthor: name,
    defaultCompany: name,
    defaultLinkedinUrl: "",
    followHandle: `${name} Peter`,
    discountCode: playbook.companyId.toUpperCase(),
    assetFolder: playbook.companyId,
    voiceDescription: "fast, practical, socially native, and brand-safe",
    productDescription:
      `${name} is the client brand for this video. Describe it only with claims that appear in the source material or campaign brief.`,
    scriptGuardrails: [
      `${name} is a client brand. Do not make scam, spam, or get-rich-quick claims.`,
      "Only make product claims that appear in the source material or the campaign brief.",
      "Do not invent pricing, statistics, customer names, earnings, or guarantees.",
      "Do not fabricate product UI, screenshots, or official-sounding endorsements.",
      ...(playbook.scriptGuardrails ?? []),
    ],
    contentAngles: [],
    contentFocusInstruction:
      `Prefer the concrete viewer pain or news story from the source first, then bridge to ${name} late as the practical payoff.`,
    upperFunnelHookStrategy: [],
    bridgeLines: [],
    productSolutionLines: [],
    productHookLine: `${name} is the product this video bridges to.`,
    engagementStrategy: [],
    brollStrategy: [],
    discountCtaText: `Follow ${name} Peter for more.`,
    defaultScript: [
      `Stewie: Everyone keeps asking what ${name} actually does.`,
      "Peter: Wait, so there is a real answer and nobody told me?",
      `Stewie: Precisely. ${name} handles the part people struggle with.`,
      `Peter: Follow ${name} Peter for more.`,
    ].join("\n"),
    defaultManualPost: `${name} is the client brand for this campaign. See the campaign brief for approved positioning and claims.`,
    integrationExample: [],
  };
  configCache.set(playbook.companyId, config);
  return config;
}

/**
 * Drop-in replacement for getCompanyConfig at server entry points:
 * hand-written configs first, then a playbook-derived fallback so playbook
 * companies work without a config/brand.ts entry.
 */
export function resolveCompanyConfig(value: unknown): CompanyConfig | null {
  const known = getCompanyConfig(value);
  if (known) {
    return known;
  }
  if (typeof value !== "string" || !value) {
    return null;
  }
  const playbook = loadBrandPlaybook(value);
  return playbook ? companyConfigFromPlaybook(playbook) : null;
}

export function clearPlaybookCompanyConfigCacheForTests(): void {
  configCache.clear();
}
