import "server-only";

import { textLooksLikeCallToAction } from "@/lib/ctaAudio";
import {
  buildExclusiveVisualContract,
  isExclusiveVisualContract,
  type ExclusiveVisualContract,
} from "@/lib/exclusiveVisualContract";
import { getBrandPlaybook } from "@/lib/brandPlaybooks";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { validateProductionInventoryScript } from "@/lib/scriptGeneration";
import type { ScriptMode } from "@/lib/types";

export type ExclusiveRenderPreflightCode =
  | "EXCLUSIVE_SCRIPT_MODE_MISMATCH"
  | "EXCLUSIVE_BROLL_REQUIRED"
  | "EXCLUSIVE_VISUAL_CONTRACT_INVALID"
  | "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED"
  | "EXCLUSIVE_VISUAL_PREFLIGHT_FAILED";

export class ExclusiveRenderPreflightError extends Error {
  readonly code: ExclusiveRenderPreflightCode;
  readonly issues: string[];

  constructor(params: {
    message: string;
    code: ExclusiveRenderPreflightCode;
    issues?: readonly string[];
  }) {
    super(params.message);
    this.name = "ExclusiveRenderPreflightError";
    this.code = params.code;
    this.issues = [...(params.issues ?? [])];
  }
}

export function isGoldenExclusiveRenderCompany(companyId: string): boolean {
  return companyId === "dapital" || companyId === "cluely";
}

export function isBrandedGoldenExclusiveScript(companyId: string, script: string): boolean {
  if (!isGoldenExclusiveRenderCompany(companyId)) return false;
  const company = resolveCompanyConfig(companyId);
  if (!company) return false;
  const aliases = [company.id, company.name, ...company.mentionAliases]
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return (aliases.length > 0 && new RegExp(`\\b(?:${aliases.join("|")})\\b`, "i").test(script)) ||
    textLooksLikeCallToAction(script);
}

/**
 * Non-ad technical explainers remain compatible with historical read/repair
 * paths. Every soft-ad/inferred Dapital or Cluely render, and every branded
 * technical request, must rebuild the server-owned visual contract.
 */
export function requiresExclusiveRenderQuality(params: {
  companyId: string;
  script: string;
  scriptMode?: ScriptMode;
}): boolean {
  if (!isGoldenExclusiveRenderCompany(params.companyId)) return false;
  return params.scriptMode !== "technical_explainer" ||
    isBrandedGoldenExclusiveScript(params.companyId, params.script);
}

type CandidateLoader = NonNullable<
  Parameters<typeof buildExclusiveVisualContract>[0]["candidateLoader"]
>;

/**
 * Rebuilds authority from the current server-side asset inventory. Call this
 * before planners, TTS, AI media, or rendering. `sourceUrl`/post text are not
 * accepted here and can never become evidence receipts by accident.
 */
export async function rebuildExclusiveRenderQualityContract(params: {
  companyId: string;
  script: string;
  scriptMode?: ScriptMode;
  enableBroll: boolean;
  submittedContract?: unknown;
  referenceId?: string;
  candidateLoader?: CandidateLoader;
}): Promise<ExclusiveVisualContract | undefined> {
  if (!requiresExclusiveRenderQuality(params)) return undefined;

  if (
    params.scriptMode === "technical_explainer" &&
    isBrandedGoldenExclusiveScript(params.companyId, params.script)
  ) {
    throw new ExclusiveRenderPreflightError({
      message: "Branded Dapital/Cluely scripts cannot use technical_explainer to bypass the exclusive quality contract.",
      code: "EXCLUSIVE_SCRIPT_MODE_MISMATCH",
    });
  }
  if (!params.enableBroll) {
    throw new ExclusiveRenderPreflightError({
      message: "Dapital/Cluely soft-ad renders require approved B-roll.",
      code: "EXCLUSIVE_BROLL_REQUIRED",
    });
  }
  if (params.submittedContract !== undefined && !isExclusiveVisualContract(params.submittedContract)) {
    throw new ExclusiveRenderPreflightError({
      message: "qualityContract is malformed.",
      code: "EXCLUSIVE_VISUAL_CONTRACT_INVALID",
    });
  }

  const submittedContract = isExclusiveVisualContract(params.submittedContract)
    ? params.submittedContract
    : undefined;
  const deterministicIssues = validateProductionInventoryScript(
    params.companyId,
    params.script,
    submittedContract,
  );
  if (deterministicIssues.length > 0) {
    throw new ExclusiveRenderPreflightError({
      message: "Exclusive script failed the pre-TTS production gate.",
      code: "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED",
      issues: deterministicIssues,
    });
  }

  const company = resolveCompanyConfig(params.companyId);
  if (!company) {
    throw new ExclusiveRenderPreflightError({
      message: `Unknown company ${params.companyId}.`,
      code: "EXCLUSIVE_SCRIPT_PREFLIGHT_FAILED",
      issues: [`Unknown company ${params.companyId}.`],
    });
  }
  const playbook = getBrandPlaybook(company);
  const approvedCtaTokens = [
    ...(playbook?.cta_library.comment_keywords.map((item) => item.keyword) ?? []),
    ...(playbook?.cta_library.discount_codes.map((item) => item.code) ?? []),
  ];
  const rebuilt = await buildExclusiveVisualContract({
    companyId: params.companyId,
    referenceId: submittedContract?.referenceId ?? params.referenceId ?? "runtime",
    script: params.script,
    approvedCtaTokens,
    candidateLoader: params.candidateLoader,
  });
  if (!rebuilt.approved) {
    throw new ExclusiveRenderPreflightError({
      message: "Exclusive script has no complete approved visual plan, so generation stopped before paid work.",
      code: "EXCLUSIVE_VISUAL_PREFLIGHT_FAILED",
      issues: rebuilt.errors,
    });
  }
  return rebuilt;
}
